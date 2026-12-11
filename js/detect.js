/* Dò mép tờ giấy trong ảnh.
   Cách làm: tạo nhiều khung ứng viên (từ dò cạnh, từ màu giấy, từ độ sáng),
   rồi CHẤM ĐIỂM từng khung theo việc 4 cạnh của nó có nằm đúng trên một đường
   biên thật trong ảnh hay không. Khung tốt nhất thắng (không phải khung to nhất).
   Sau đó tinh chỉnh từng cạnh cho khớp sát mép giấy. */
/* global self */
(function (root) {
  const DEFAULTS = {
    minAreaRatio: 0.12,
    minScore: 0.4,       // điểm tối thiểu để coi là đã thấy giấy
    edgeThreshold: 14,   // độ mạnh tối thiểu của biên (đã chuẩn hóa)
    samplesPerSide: 36,
    colorThreshold: 16, // chênh lệch màu tối thiểu giữa hai bên mép
  };

  function orderQuad(pts) {
    const c = [pts.reduce((s, p) => s + p[0], 0) / 4, pts.reduce((s, p) => s + p[1], 0) / 4];
    const sorted = [...pts].sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
    // bắt đầu từ góc trên-trái (tổng x+y nhỏ nhất), đi theo chiều kim đồng hồ
    let start = 0;
    sorted.forEach((p, i) => { if (p[0] + p[1] < sorted[start][0] + sorted[start][1]) start = i; });
    return [0, 1, 2, 3].map((i) => sorted[(start + i) % 4]);
  }

  function quadArea(q) {
    let a = 0;
    for (let i = 0; i < 4; i++) { const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % 4]; a += x1 * y2 - x2 * y1; }
    return Math.abs(a) / 2;
  }

  function anglesOk(q) {
    for (let i = 0; i < 4; i++) {
      const p = q[(i + 3) % 4], c = q[i], n = q[(i + 1) % 4];
      const v1 = [p[0] - c[0], p[1] - c[1]], v2 = [n[0] - c[0], n[1] - c[1]];
      const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) + 1e-9);
      const deg = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
      if (deg < 45 || deg > 135) return false;
    }
    return true;
  }

  function matToPts(m) {
    const pts = [];
    for (let i = 0; i < m.rows; i++) pts.push([m.data32S[i * 2], m.data32S[i * 2 + 1]]);
    return pts;
  }

  // Độ mạnh biên vuông góc với cạnh tại điểm (x,y) theo pháp tuyến (nx,ny)
  function makeGrad(cv, gray) {
    const dx = new cv.Mat(), dy = new cv.Mat();
    cv.Sobel(gray, dx, cv.CV_16S, 1, 0, 3);
    cv.Sobel(gray, dy, cv.CV_16S, 0, 1, 3);
    const W = gray.cols, H = gray.rows, gx = dx.data16S.slice(), gy = dy.data16S.slice();
    dx.delete(); dy.delete();
    return {
      W, H,
      at(x, y, nx, ny) {
        const xi = Math.round(x), yi = Math.round(y);
        if (xi < 1 || yi < 1 || xi >= W - 1 || yi >= H - 1) return 0;
        const i = yi * W + xi;
        return Math.abs(gx[i] * nx + gy[i] * ny) / 4;
      },
    };
  }

  // Lấy màu (đã làm mờ, đã xóa chữ) để so hai bên mép
  function makeColor(cv, rgbClosed) {
    const W = rgbClosed.cols, H = rgbClosed.rows, d = rgbClosed.data.slice();
    return (x, y) => {
      const xi = Math.min(W - 1, Math.max(0, Math.round(x))), yi = Math.min(H - 1, Math.max(0, Math.round(y)));
      const i = (yi * W + xi) * 3;
      return [d[i], d[i + 1], d[i + 2]];
    };
  }

  // Tỉ lệ điểm trên mỗi cạnh có biên thật
  function sideSupport(grad, a, b, o, color) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 8) return 0;
    const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
    let hit = 0;
    const N = o.samplesPerSide;
    for (let k = 0; k < N; k++) {
      const t = 0.06 + 0.88 * (k / (N - 1));
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      let best = 0;
      for (let d = -2; d <= 2; d++) best = Math.max(best, grad.at(x + nx * d, y + ny * d, nx, ny));
      let ok = best >= o.edgeThreshold;
      if (!ok && color) {
        // hai bên mép khác màu rõ (ví dụ thẻ xanh trên bàn gỗ cùng độ sáng)
        const ci = color(x + nx * 5, y + ny * 5), co = color(x - nx * 5, y - ny * 5);
        ok = Math.hypot(ci[0] - co[0], ci[1] - co[1], ci[2] - co[2]) >= o.colorThreshold;
      }
      if (ok) hit++;
    }
    return hit / N;
  }

  function score(grad, q, imgArea, o, color) {
    const s = [0, 1, 2, 3].map((i) => sideSupport(grad, q[i], q[(i + 1) % 4], o, color));
    const min = Math.min(...s), mean = s.reduce((a, b) => a + b, 0) / 4;
    const area = quadArea(q) / imgArea;
    return { value: 0.55 * min + 0.45 * mean + 0.12 * Math.sqrt(area), sides: s };
  }

  // Tinh chỉnh: dò lại đúng vị trí biên dọc mỗi cạnh, khớp đường thẳng, lấy giao điểm làm góc
  function refine(grad, q, o) {
    const lines = [];
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
      const pts = [];
      const N = 48;
      for (let k = 0; k < N; k++) {
        const t = 0.08 + 0.84 * (k / (N - 1));
        const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        let best = 0, bd = 0;
        for (let d = -6; d <= 6; d++) {
          const g = grad.at(x + nx * d, y + ny * d, nx, ny);
          if (g > best) { best = g; bd = d; }
        }
        if (best >= o.edgeThreshold) pts.push([x + nx * bd, y + ny * bd]);
      }
      if (pts.length < N * 0.35) { lines.push(null); continue; }
      // khớp đường thẳng (bình phương tối thiểu theo phương vuông góc)
      const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      let sxx = 0, syy = 0, sxy = 0;
      for (const [x, y] of pts) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
      const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      lines.push({ p: [mx, my], d: [Math.cos(ang), Math.sin(ang)] });
    }
    const out = [];
    for (let i = 0; i < 4; i++) {
      const l1 = lines[(i + 3) % 4], l2 = lines[i];
      if (!l1 || !l2) { out.push(q[i]); continue; }
      const den = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
      if (Math.abs(den) < 1e-6) { out.push(q[i]); continue; }
      const t = ((l2.p[0] - l1.p[0]) * l2.d[1] - (l2.p[1] - l1.p[1]) * l2.d[0]) / den;
      const p = [l1.p[0] + l1.d[0] * t, l1.p[1] + l1.d[1] * t];
      // không cho góc nhảy quá xa
      if (Math.hypot(p[0] - q[i][0], p[1] - q[i][1]) > 14) out.push(q[i]); else out.push(p);
    }
    return out;
  }

  function findQuad(cv, rgba, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const W = rgba.cols, H = rgba.rows, imgArea = W * H;
    const minArea = o.minAreaRatio * imgArea;
    const del = (...m) => m.forEach((x) => x && !x.isDeleted() && x.delete());

    const rgb = new cv.Mat(), gray = new cv.Mat(), hsv = new cv.Mat(), closed = new cv.Mat();
    const paper = new cv.Mat(), tmp = new cv.Mat(), edges = new cv.Mat();
    const k9 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9));
    const k3 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    const cands = [];

    const addFromContours = (bin, mode) => {
      const contours = new cv.MatVector(), hier = new cv.Mat();
      cv.findContours(bin, contours, hier, mode, cv.CHAIN_APPROX_SIMPLE);
      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        if (cv.contourArea(c) < minArea * 0.7) { c.delete(); continue; }
        const hull = new cv.Mat();
        cv.convexHull(c, hull);
        const peri = cv.arcLength(hull, true);
        for (const eps of [0.015, 0.025, 0.04, 0.06, 0.08]) {
          const ap = new cv.Mat();
          cv.approxPolyDP(hull, ap, eps * peri, true);
          if (ap.rows === 4) { cands.push(orderQuad(matToPts(ap))); ap.delete(); break; }
          ap.delete();
        }
        // khung xoay nhỏ nhất bao quanh: hữu ích khi giấy hơi cong
        const r = cv.minAreaRect(hull);
        const pts = cv.RotatedRect.points(r).map((p) => [p.x, p.y]);
        cands.push(orderQuad(pts));
        hull.delete(); c.delete();
      }
      contours.delete(); hier.delete();
    };

    // Ghép khung từ 2 đường ngang + 2 đường dọc
    const addFromLines = (bin) => {
      const before = cands.length;
      const lines = new cv.Mat();
      const minLen = 0.12 * Math.min(W, H);
      cv.HoughLinesP(bin, lines, 1, Math.PI / 180, 30, minLen, 14);
      // gộp các đoạn cùng nằm trên một đường
      const merged = [];
      const nLines = lines.data32S.length / 4; // OpenCV 5 trả về 1 hàng x N cột
      for (let i = 0; i < nLines; i++) {
        const [x1, y1, x2, y2] = lines.data32S.slice(i * 4, i * 4 + 4);
        const len = Math.hypot(x2 - x1, y2 - y1);
        let th = Math.atan2(y2 - y1, x2 - x1);
        if (th < 0) th += Math.PI;
        if (th >= Math.PI) th -= Math.PI;
        const nx = -Math.sin(th), ny = Math.cos(th);
        const rho = x1 * nx + y1 * ny;
        const m = merged.find((l) => {
          let d = Math.abs(l.th - th); d = Math.min(d, Math.PI - d);
          return d < 0.05 && Math.abs(l.rho - (d === Math.abs(l.th - th) ? rho : -rho)) < 6;
        });
        if (m) m.len += len;
        else merged.push({ th, rho, nx, ny, len, p: [x1, y1], d: [Math.cos(th), Math.sin(th)] });
      }
      if (o.debug) o.debug.raw = { rows: lines.rows, cols: lines.cols, type: lines.type(), merged: merged.length, nz: cv.countNonZero(bin) };
      lines.delete();
      const horiz = merged.filter((l) => Math.abs(Math.sin(l.th)) < 0.71).sort((a, b) => b.len - a.len).slice(0, 10);
      const vert = merged.filter((l) => Math.abs(Math.sin(l.th)) >= 0.71).sort((a, b) => b.len - a.len).slice(0, 10);
      const meet = (a, b) => {
        const den = a.d[0] * b.d[1] - a.d[1] * b.d[0];
        if (Math.abs(den) < 1e-6) return null;
        const t = ((b.p[0] - a.p[0]) * b.d[1] - (b.p[1] - a.p[1]) * b.d[0]) / den;
        return [a.p[0] + a.d[0] * t, a.p[1] + a.d[1] * t];
      };
      const mx = W * 0.04, my = H * 0.04;
      const inside = (p) => p && p[0] > -mx && p[1] > -my && p[0] < W + mx && p[1] < H + my;
      for (let i = 0; i < horiz.length; i++) for (let j = i + 1; j < horiz.length; j++) {
        for (let k = 0; k < vert.length; k++) for (let l = k + 1; l < vert.length; l++) {
          const pts = [meet(horiz[i], vert[k]), meet(horiz[i], vert[l]), meet(horiz[j], vert[k]), meet(horiz[j], vert[l])];
          if (pts.every(inside)) cands.push(orderQuad(pts));
        }
      }
      if (o.debug) o.debug.lines = { h: horiz.length, v: vert.length, cands: cands.length - before };
    };

    let grad, color;
    try {
      cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
      cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
      // xóa chữ, dòng kẻ, gáy lò xo để chỉ còn các vùng lớn
      cv.morphologyEx(gray, closed, cv.MORPH_CLOSE, k9, new cv.Point(-1, -1), 2);
      grad = makeGrad(cv, closed);
      {
        const rc = new cv.Mat();
        cv.GaussianBlur(rgb, rc, new cv.Size(5, 5), 0);
        cv.morphologyEx(rc, rc, cv.MORPH_CLOSE, k9, new cv.Point(-1, -1), 2);
        color = makeColor(cv, rc);
        rc.delete();
      }

      // 0) ghép khung từ các đường thẳng dài (giấy dính sát vật khác vẫn tìm được)
      cv.Canny(closed, edges, 15, 45);
      addFromLines(edges);

      // 1) dò cạnh
      for (const [lo, hi] of [[12, 36], [25, 75], [50, 150]]) {
        cv.Canny(closed, edges, lo, hi);
        cv.dilate(edges, edges, k3);
        addFromContours(edges, cv.RETR_LIST);
      }

      // 2) theo màu: giấy sáng và ít màu (gỗ, vải thì có màu)
      cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
      const ch = new cv.MatVector();
      cv.split(hsv, ch);
      const s = ch.get(1), v = ch.get(2);
      cv.addWeighted(v, 1, s, -1.6, 0, paper);
      s.delete(); v.delete(); ch.delete();
      cv.GaussianBlur(paper, paper, new cv.Size(7, 7), 0);
      cv.morphologyEx(paper, paper, cv.MORPH_CLOSE, k9, new cv.Point(-1, -1), 2);
      cv.threshold(paper, tmp, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      cv.morphologyEx(tmp, tmp, cv.MORPH_OPEN, k9, new cv.Point(-1, -1), 1);
      addFromContours(tmp, cv.RETR_EXTERNAL);
      cv.Canny(paper, edges, 20, 60);
      cv.dilate(edges, edges, k3);
      addFromContours(edges, cv.RETR_LIST);

      // 3) theo độ sáng
      cv.threshold(closed, tmp, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      addFromContours(tmp, cv.RETR_EXTERNAL);
    } finally {
      del(rgb, gray, hsv, closed, paper, tmp, edges, k9, k3);
    }

    // chấm điểm
    let best = null;
    const seen = [];
    for (const q of cands) {
      const area = quadArea(q);
      if (area < minArea || !anglesOk(q)) continue;
      const key = q.flat().map((v) => Math.round(v / 6)).join(',');
      if (seen.includes(key)) continue;
      seen.push(key);
      const sc = score(grad, q, imgArea, o, color);
      if (o.debug && o.debug.gt) {
        const e = !o.debug.gt ? 1 : Math.max(...q.map((p, i) => Math.hypot(p[0] / W - o.debug.gt[i][0], p[1] / H - o.debug.gt[i][1])));
        if (!o.debug.near || e < o.debug.near.e) o.debug.near = { e, score: sc.value, sides: sc.sides };
      }
      if (!best || sc.value > best.score) best = { q, score: sc.value, sides: sc.sides };
    }
    if (o.debug) o.debug.best = best && { score: best.score, sides: best.sides, q: best.q.map(([x, y]) => [x / W, y / H]) };
    if (!best || best.score < o.minScore) return null;
    let q = refine(grad, best.q, o);
    if (!anglesOk(q) || quadArea(q) < minArea) q = best.q;
    q = q.map(([x, y]) => [Math.min(W, Math.max(0, x)), Math.min(H, Math.max(0, y))]);
    return { quad: q.map(([x, y]) => [x / W, y / H]), score: best.score };
  }

  // Tinh chỉnh khung trên ảnh độ phân giải cao (sau khi chụp / nhập ảnh).
  // Chỉ bám vào mép có giấy sáng ở trong, nền tối hơn ở ngoài, nên không bị chữ hay dòng kẻ kéo vào trong.
  function refineHiRes(cv, rgba, quadN, opts = {}) {
    const o = { searchRatio: 0.012, maxMoveRatio: 0.015, minEdge: 6, minSupport: 0.4, ...opts };
    const W = rgba.cols, H = rgba.rows, diag = Math.hypot(W, H);
    const gray = new cv.Mat();
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    const dx = new cv.Mat(), dy = new cv.Mat();
    cv.Sobel(gray, dx, cv.CV_16S, 1, 0, 3);
    cv.Sobel(gray, dy, cv.CV_16S, 0, 1, 3);
    const gx = dx.data16S, gy = dy.data16S;
    // độ tăng sáng theo hướng vào trong trang (dương = trong sáng hơn ngoài)
    const g = (x, y, nx, ny) => {
      const xi = Math.round(x), yi = Math.round(y);
      if (xi < 1 || yi < 1 || xi >= W - 1 || yi >= H - 1) return 0;
      const i = yi * W + xi;
      return (gx[i] * nx + gy[i] * ny) / 4;
    };
    const q = quadN.map(([x, y]) => [x * W, y * H]);
    const R = Math.max(4, Math.round(diag * o.searchRatio));
    // chiều pháp tuyến hướng vào trong: kiểm tra bằng tâm khung
    const cx = q.reduce((t, p) => t + p[0], 0) / 4, cy = q.reduce((t, p) => t + p[1], 0) / 4;
    const lines = [];
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
      const mx0 = (a[0] + b[0]) / 2, my0 = (a[1] + b[1]) / 2;
      if ((cx - mx0) * nx + (cy - my0) * ny < 0) { nx = -nx; ny = -ny; }
      // cạnh nằm sát mép ảnh (giấy bị khung chụp cắt) thì giữ nguyên
      const nearBorder = [a, b].every((p) => p[0] < 3 || p[1] < 3 || p[0] > W - 4 || p[1] > H - 4);
      if (nearBorder) { lines.push(null); continue; }
      let pts = [];
      const N = 80;
      for (let k = 0; k < N; k++) {
        const t = 0.06 + 0.88 * (k / (N - 1));
        const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        let best = 0, bd = 0;
        for (let d = -R; d <= R; d++) {
          const v = g(x + nx * d, y + ny * d, nx, ny);
          if (v > best) { best = v; bd = d; }
        }
        if (best >= o.minEdge) pts.push([x + nx * bd, y + ny * bd, best]);
      }
      if (pts.length < N * o.minSupport) { lines.push(null); continue; }
      // khớp đường thẳng, bỏ dần các điểm lệch (chữ, bóng) rồi khớp lại
      let line = null;
      for (let it = 0; it < 3; it++) {
        const sw = pts.reduce((t, p) => t + p[2], 0);
        const mx = pts.reduce((t, p) => t + p[0] * p[2], 0) / sw, my = pts.reduce((t, p) => t + p[1] * p[2], 0) / sw;
        let sxx = 0, syy = 0, sxy = 0;
        for (const [x, y, w] of pts) { sxx += w * (x - mx) ** 2; syy += w * (y - my) ** 2; sxy += w * (x - mx) * (y - my); }
        const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        line = { p: [mx, my], d: [Math.cos(ang), Math.sin(ang)] };
        const res = pts.map(([x, y]) => Math.abs((x - mx) * -line.d[1] + (y - my) * line.d[0]));
        const sorted = [...res].sort((u, v) => u - v);
        const lim = Math.max(1.5, sorted[Math.floor(sorted.length * 0.6)] * 2.5);
        const keep = pts.filter((_, j) => res[j] <= lim);
        if (keep.length === pts.length || keep.length < N * o.minSupport * 0.8) break;
        pts = keep;
      }
      lines.push(line);
    }
    dx.delete(); dy.delete(); gray.delete();
    const maxMove = diag * o.maxMoveRatio;
    const out = q.map((p, i) => {
      const l1 = lines[(i + 3) % 4], l2 = lines[i];
      if (!l1 || !l2) return p;
      const den = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
      if (Math.abs(den) < 1e-6) return p;
      const t = ((l2.p[0] - l1.p[0]) * l2.d[1] - (l2.p[1] - l1.p[1]) * l2.d[0]) / den;
      const c = [l1.p[0] + l1.d[0] * t, l1.p[1] + l1.d[1] * t];
      return Math.hypot(c[0] - p[0], c[1] - p[1]) > maxMove ? p : c;
    });
    if (!anglesOk(out)) return quadN;
    return out.map(([x, y]) => [Math.min(1, Math.max(0, x / W)), Math.min(1, Math.max(0, y / H))]);
  }

  root.QuetDetect = { findQuad, orderQuad, refineHiRes };
})(typeof self !== 'undefined' ? self : this);
