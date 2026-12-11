// ===================== CONFIG =====================
// Mọi thông số chỉnh được của app nằm ở đây.
export const CONFIG = {
  appName: 'Quét PDF',
  version: '1.7.5',

  camera: {
    idealWidth: 3840,          // xin độ phân giải cao nhất có thể
    idealHeight: 2160,
    detectWidth: 480,          // ảnh thu nhỏ dùng để dò mép giấy trực tiếp
    detectIntervalMs: 120,     // chu kỳ dò mép
    smoothing: 0.45,           // làm mượt khung xanh (0 = đứng yên, 1 = không mượt)
    fullResPhoto: true,        // chụp ảnh độ phân giải đầy đủ (ImageCapture) thay vì lấy khung hình video
    photoTimeoutMs: 4000,      // quá thời gian này thì lấy khung hình video
    captureAnimMs: 900,
    stabilize: {
      window: 4,               // xét 4 lần dò gần nhất
      needAgree: 2,            // cần ít nhất 2 lần cho cùng một khung mới hiện khung
      agreeTol: 0.035,         // hai khung lệch nhau dưới 3,5% cạnh ảnh thì coi là một
      jumpTol: 0.08,           // khung mới lệch quá 8%: nhảy thẳng sang, không trượt dần
      holdMs: 450,             // mất dấu thì giữ khung cũ chừng này rồi mới ẩn
      minAngle: 40,            // góc trong của khung phải 40°–140° (loại tam giác, hình méo)
    },        // hiệu ứng ảnh vừa chụp dựng thẳng rồi bay vào xấp trang
  },

  autoCapture: {
    enabledByDefault: false,
    holdMs: 1100,              // giữ yên bao lâu thì tự chụp
    stableTolerance: 0.025,    // sai lệch góc tối đa (tỉ lệ cạnh ảnh) vẫn coi là "yên"
    rearmMoveRatio: 0.12,      // phải dịch giấy bao nhiêu mới tự chụp trang tiếp theo
  },

  detection: {
    minAreaRatio: 0.12,        // giấy phải chiếm ít nhất 12% khung hình
    refineMaxSide: 1600,       // sau khi chụp: tinh chỉnh khung trên ảnh cỡ này cho khớp mép giấy
  },

  processing: {
    originalMaxSide: 4000,     // ảnh gốc lưu lại để chỉnh sau
    outputMaxSide: 3000,       // ảnh sau khi nắn thẳng (~ A4 ở 250 dpi)
    thumbMaxSide: 360,
    quickMaxSide: 520,         // ảnh nắn nhanh cho hiệu ứng lúc chụp
    previewMaxSide: 560, compareMaxSide: 1400, // compareMaxSide: ảnh gốc nét khi giữ nút "So gốc"       // ảnh xem trước của bộ lọc (cũng hiện tạm khi vừa đổi bộ lọc)
    jpegQuality: 0.9,
    // Các bước tự xóa phần ở mép trang. Tắt hết (0 / null) vì dễ làm mất chữ sát mép.
    edgeTrim: 0,               // cắt bớt viền mỏng quanh trang (tỉ lệ)
    borderClean: 0,            // tô trắng mảng tối dính mép (tỉ lệ dải mép)
    removeBinding: null,       // bỏ gáy lò xo, lỗ bấm (null = tắt)
    shape: {
      // Tỉ lệ khổ giấy chuẩn (cạnh dài / cạnh ngắn). Tỉ lệ đo được gần một khổ chuẩn thì lấy đúng khổ đó,
      // để trang không bị dẹt/dài ra vài %.
      snapRatios: [1.4142, 1.2941, 1.6471], // A4/A5/B5..., Letter, Legal
      snapTol: 0.04,           // lệch tối đa 4% thì mới nắn về khổ chuẩn
      // Xoay thẳng phần chữ/dòng kẻ còn nghiêng nhẹ sau khi nắn (do khung lệch chút ít)
      deskewMaxDeg: 4,         // chỉ sửa khi nghiêng không quá 4 độ (0 = tắt)
      deskewMinDeg: 0.3,       // nghiêng ít hơn thì để nguyên
      deskewGain: 1.8,         // dòng chữ phải thẳng hàng hơn rõ rệt (x1.8) mới xoay; chữ viết tay nghiêng thì để nguyên
    },
    defaultFilter: 'doc',
  },

  filters: [
    { id: 'original', label: 'Gốc', inSettings: true },
    { id: 'noshadow', label: 'Không bóng' },
    { id: 'enhance', label: 'Tăng cường', inSettings: true },
    { id: 'doc', label: 'Thần kỳ', inSettings: true },
    { id: 'gray', label: 'Xám' },
    { id: 'bw', label: 'Đen trắng', short: 'Đ.trắng', inSettings: true },
  ],

  // Kích thước giấy theo point (1/72 inch)
  // Màn Cắt góc
  crop: {
    handleHitPx: 40,           // bán kính chạm trúng góc / thanh giữa cạnh
    snapRadiusPx: 16,          // thả cạnh cách mép giấy thật trong khoảng này (px màn hình) thì tự bám
    snapMinEdge: 3,            // độ tương phản tối thiểu của mép (mức xám/px) — mép tờ trắng trên xấp trắng rất mờ
    snapContrast: 1.6,         // mép phải rõ hơn hẳn vùng xung quanh (x1.6)
    cornerFarRatio: 0.35,      // khi kéo góc: cho cạnh xoay nhẹ quanh góc bên kia
    edgeMaxSide: 900,          // ảnh thu nhỏ để dò mép
  },
  pageSizes: [
    { id: 'a4', label: 'A4', w: 595.28, h: 841.89 },
    { id: 'fit', label: 'Vừa ảnh' },
    { id: 'letter', label: 'Letter', w: 612, h: 792 },
  ],
  pageMarginPt: 0,

  quality: [
    { id: 'small', label: 'Nhỏ', maxSide: 1400, jpeg: 0.6 },
    { id: 'medium', label: 'Vừa', maxSide: 2000, jpeg: 0.75 },
    { id: 'high', label: 'Nét nhất', maxSide: 2800, jpeg: 0.9 },
  ],
  defaultPageSize: 'a4',
  defaultQuality: 'medium',
  shareSizeHintBytes: 25 * 1024 * 1024,   // trên mức này thì nhắc file nặng

  categories: ['Hóa đơn', 'Hợp đồng', 'Giấy tờ', 'Khác'],

  // CCCD: kích thước thật 85.6 x 53.98 mm, đặt trên trang A4
  idCard: { widthMm: 85.6, heightMm: 53.98, pageDpi: 300, gapMm: 18 },
};
