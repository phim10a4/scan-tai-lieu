// ===================== CONFIG =====================
// Mọi thông số chỉnh được của app nằm ở đây.
export const CONFIG = {
  appName: 'Quét PDF',
  version: '1.3.1',

  camera: {
    idealWidth: 3840,          // xin độ phân giải cao nhất có thể
    idealHeight: 2160,
    detectWidth: 480,          // ảnh thu nhỏ dùng để dò mép giấy trực tiếp
    detectIntervalMs: 120,     // chu kỳ dò mép
    smoothing: 0.45,           // làm mượt khung xanh (0 = đứng yên, 1 = không mượt)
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
    originalMaxSide: 3000,     // ảnh gốc lưu lại để chỉnh sau
    outputMaxSide: 2400,       // ảnh sau khi nắn thẳng
    thumbMaxSide: 360,
    previewMaxSide: 560,       // ảnh xem trước của bộ lọc (cũng hiện tạm khi vừa đổi bộ lọc)
    jpegQuality: 0.9,
    edgeTrim: 0.008,           // cắt bớt viền mỏng quanh trang (tỉ lệ), tránh dính mép bàn
    defaultFilter: 'doc',
  },

  filters: [
    { id: 'original', label: 'Gốc' },
    { id: 'doc', label: 'Tài liệu' },
    { id: 'gray', label: 'Xám' },
    { id: 'bw', label: 'Đen trắng' },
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
