// ===================== CONFIG =====================
// Mọi thông số chỉnh được của app nằm ở đây.
export const CONFIG = {
  appName: 'Quét PDF',
  version: '1.5.2',

  camera: {
    idealWidth: 3840,          // xin độ phân giải cao nhất có thể
    idealHeight: 2160,
    detectWidth: 480,          // ảnh thu nhỏ dùng để dò mép giấy trực tiếp
    detectIntervalMs: 120,     // chu kỳ dò mép
    smoothing: 0.45,           // làm mượt khung xanh (0 = đứng yên, 1 = không mượt)
    fullResPhoto: true,        // chụp ảnh độ phân giải đầy đủ (ImageCapture) thay vì lấy khung hình video
    photoTimeoutMs: 4000,      // quá thời gian này thì lấy khung hình video
    captureAnimMs: 900,        // hiệu ứng ảnh vừa chụp dựng thẳng rồi bay vào xấp trang
  },

  autoCapture: {
    enabledByDefault: false,
    holdMs: 1100,              // giữ yên bao lâu thì tự chụp
    stableTolerance: 0.025,    // sai lệch góc tối đa (tỉ lệ cạnh ảnh) vẫn coi là "yên"
    rearmMoveRatio: 0.12,      // phải dịch giấy bao nhiêu mới tự chụp trang tiếp theo
  },

  detection: {
    minAreaRatio: 0.12,        // giấy phải chiếm ít nhất 12% khung hình
  },

  processing: {
    originalMaxSide: 4000,     // ảnh gốc lưu lại để chỉnh sau
    outputMaxSide: 3000,       // ảnh sau khi nắn thẳng (~ A4 ở 250 dpi)
    thumbMaxSide: 360,
    quickMaxSide: 520,         // ảnh nắn nhanh cho hiệu ứng lúc chụp
    previewMaxSide: 560,       // ảnh xem trước của bộ lọc (cũng hiện tạm khi vừa đổi bộ lọc)
    jpegQuality: 0.9,
    edgeTrim: 0.008,
    borderClean: 0.025,          // tô trắng mảng tối dính mép trong dải 2.5% (0 để tắt)
    // bỏ gáy lò xo, lỗ bấm, dải tối dính ở mép trang (đặt null để tắt)
    removeBinding: {
      maxDepth: 0.12,   // cắt sâu tối đa 12% mỗi cạnh
      minDark: 0.16,    // gáy lò xo: đường sát mép có >16% điểm tối…
      minRings: 8,      // …gồm ít nhất 8 đốm tối…
      regularity: 0.7,  // …lặp lại đều (70% khoảng cách giống nhau)
      solidDark: 0.6,   // hoặc là dải tối liền (>60% điểm tối): mép bàn, bóng
      maxGap: 0.012,    // cho phép hở tối đa 1.2% giữa vòng lò xo và lỗ bấm
      darkRatio: 0.72,  // điểm tối: tối hơn 72% màu giấy
      extra: 0.006,     // cắt thêm một chút sau dải tối
    },           // cắt bớt viền mỏng quanh trang (tỉ lệ), tránh dính mép bàn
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
