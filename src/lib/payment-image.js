'use strict';

const path = require('path');
const QRCode = require('qrcode');
const sharp = require('sharp');

// 服务器缺少 fontconfig 配置，SVG 文字无法找到中文字体（会显示方框），
// 因此中文文字改用 Pango 直接加载随应用附带的 Noto Sans CJK SC 字体文件。
const CJK_FONT = path.join(__dirname, '..', '..', 'fonts', 'NotoSansCJK-Regular.ttc');

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 用 Pango 渲染一行文字为 PNG，返回 { buf, width, height } */
async function textPng(text, { size = 16, color = '#0f172a', bold = false, mono = false } = {}) {
  const family = mono ? 'DejaVu Sans Mono' : 'Noto Sans CJK SC';
  const weight = bold ? ' bold' : '';
  const markup =
    '<span font="' + family + weight + ' ' + size + '" foreground="' + color + '">' + escapeXml(text) + '</span>';
  const buf = await sharp({
    text: { text: markup, fontfile: CJK_FONT, rgba: true, dpi: 72 },
  })
    .png()
    .toBuffer();
  const meta = await sharp(buf).metadata();
  return { buf, width: meta.width || 0, height: meta.height || 0 };
}

/** 生成一行居中文字的合成层 */
async function centered(text, centerX, centerY, opts) {
  const t = await textPng(text, opts);
  return {
    input: t.buf,
    left: Math.round(centerX - t.width / 2),
    top: Math.round(centerY - t.height / 2),
  };
}

/**
 * 生成 USDT-TRC20 充值收款卡片 PNG（全中文标签 + 二维码 + 完整收款地址 + 精确应付金额 + 订单号）
 */
async function renderUsdtCard({ address, amount, orderNo, network = 'TRC20', expireMinutes = 60 }) {
  const width = 680;
  const height = 840;
  const amountStr = Number(amount).toFixed(4);

  const qrBuf = await QRCode.toBuffer(String(address), {
    type: 'png',
    width: 300,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#0f172a', light: '#ffffff' },
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e3a8a"/>
    </linearGradient>
    <linearGradient id="pill" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#2563eb"/>
      <stop offset="100%" stop-color="#0284c7"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" rx="28" fill="#f8fafc"/>
  <rect x="0" y="0" width="${width}" height="148" rx="28" fill="url(#bg)"/>
  <rect x="0" y="110" width="${width}" height="38" fill="url(#bg)"/>
  <rect x="230" y="112" width="220" height="26" rx="13" fill="url(#pill)"/>
  <rect x="44" y="172" width="592" height="114" rx="18" fill="#ffffff" stroke="#cbd5e1" stroke-width="2"/>
  <rect x="174" y="308" width="332" height="332" rx="20" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>
  <rect x="44" y="662" width="592" height="86" rx="16" fill="#eff6ff" stroke="#93c5fd" stroke-width="2"/>
</svg>`;

  const layers = [{ input: qrBuf, left: 190, top: 324 }];
  const labels = [
    ['air管理系统', 340, 52, { size: 30, color: '#ffffff', bold: true }],
    [`USDT（${network}）自助充值`, 340, 92, { size: 18, color: '#bfdbfe' }],
    ['仅支持 TRON 网络', 340, 125, { size: 14, color: '#ffffff', bold: true }],
    ['请精确支付金额', 340, 204, { size: 16, color: '#64748b', bold: true }],
    [`${amountStr} USDT`, 340, 252, { size: 40, color: '#dc2626', bold: true }],
    [`TRC20 收款地址`, 340, 688, { size: 14, color: '#1d4ed8', bold: true }],
    [String(address), 340, 724, { size: 21, color: '#0f172a', bold: true, mono: true }],
    [`订单：${orderNo}    |    有效期 ${expireMinutes} 分钟`, 340, 780, { size: 15, color: '#475569' }],
    ['请按上方精确小数金额转账，到账后自动入账', 340, 810, { size: 14, color: '#b91c1c', bold: true }],
  ];
  for (const [text, cx, cy, opts] of labels) {
    layers.push(await centered(text, cx, cy, opts));
  }

  return await sharp(Buffer.from(svg)).composite(layers).png({ compressionLevel: 6 }).toBuffer();
}

module.exports = { renderUsdtCard };
