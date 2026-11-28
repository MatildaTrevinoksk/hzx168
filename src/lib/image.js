const fs = require('fs');
const path = require('path');

const UPLOAD_DIR = process.env.UPLOAD_DIR || '/var/www/huazhixiao/uploads';
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || 'https://hzx168.cc').replace(/\/$/, '');
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];
const VARIANT_RE = /_(t|m)\.webp$/i;
const VARIANTS = {
  t: { max: 256, suffix: '_t' },
  m: { max: 1280, suffix: '_m' },
};

function getSharp() {
  try {
    return require('sharp');
  } catch {
    return null;
  }
}

function stripOrigin(value) {
  if (!value || typeof value !== 'string') return '';
  let v = value.trim();
  if (!v) return '';
  if (PUBLIC_ORIGIN && (v === PUBLIC_ORIGIN || v.startsWith(`${PUBLIC_ORIGIN}/`))) {
    v = v.slice(PUBLIC_ORIGIN.length) || '/';
  }
  if (/^https?:\/\//i.test(v)) {
    try {
      const u = new URL(v);
      if (u.pathname.startsWith('/uploads/')) return u.pathname;
      return v;
    } catch {
      return v;
    }
  }
  if (!v.startsWith('/')) v = `/${v}`;
  return v;
}

function isLocalUpload(value) {
  const v = stripOrigin(value);
  return v.startsWith('/uploads/');
}

function absFromRel(rel) {
  return path.join(UPLOAD_DIR, String(rel).replace(/^\/uploads\//, ''));
}

function variantRel(rel, kind) {
  const ext = path.extname(rel);
  const base = ext ? rel.slice(0, -ext.length) : rel;
  return `${base}${VARIANTS[kind].suffix}.webp`;
}

function fileExists(rel) {
  try {
    return fs.existsSync(absFromRel(rel));
  } catch {
    return false;
  }
}

function originalRel(value) {
  const v = stripOrigin(value);
  if (!v) return '';
  if (!isLocalUpload(v)) return v;
  if (!VARIANT_RE.test(v)) return v;
  const base = v.replace(VARIANT_RE, '');
  for (const ext of IMAGE_EXTS) {
    if (fileExists(base + ext)) return base + ext;
  }
  return v;
}

function publicUrl(value) {
  const v = stripOrigin(value);
  if (!v) return '';
  return v;
}

function publicVariant(value, kind) {
  const orig = originalRel(value);
  if (!orig) return '';
  if (!isLocalUpload(orig)) return publicUrl(orig);
  const vr = variantRel(orig, kind);
  if (fileExists(vr)) return vr;
  return publicUrl(orig);
}

function publicThumb(value) {
  return publicVariant(value, 't');
}

function publicDisplay(value) {
  return publicVariant(value, 'm');
}

function publicOriginal(value) {
  return publicUrl(originalRel(value));
}

function storedUploadPath(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return '';
  const orig = originalRel(trimmed);
  return orig || stripOrigin(trimmed);
}

async function writeVariants(absOriginal) {
  const sharp = getSharp();
  if (!sharp) throw new Error('sharp 未安装');
  const ext = path.extname(absOriginal);
  if (!IMAGE_EXTS.includes(ext.toLowerCase())) return {};
  if (VARIANT_RE.test(path.basename(absOriginal))) return {};
  if (!fs.existsSync(absOriginal)) throw new Error('原图不存在');
  const srcStat = fs.statSync(absOriginal);
  const written = {};
  for (const [kind, conf] of Object.entries(VARIANTS)) {
    const out = absOriginal.slice(0, -ext.length) + conf.suffix + '.webp';
    if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= srcStat.mtimeMs) {
      written[kind] = out;
      continue;
    }
    await sharp(absOriginal, { failOn: 'none', animated: false })
      .rotate()
      .resize({
        width: conf.max,
        height: conf.max,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 80, effort: 4 })
      .toFile(out);
    written[kind] = out;
  }
  return written;
}

async function backfillUploadVariants() {
  const dir = path.join(UPLOAD_DIR, 'cs');
  const result = { done: 0, skip: 0, fail: 0, errors: [] };
  if (!fs.existsSync(dir)) return result;
  const names = fs.readdirSync(dir);
  for (const name of names) {
    const ext = path.extname(name).toLowerCase();
    if (!IMAGE_EXTS.includes(ext) || VARIANT_RE.test(name)) {
      result.skip += 1;
      continue;
    }
    try {
      await writeVariants(path.join(dir, name));
      result.done += 1;
    } catch (err) {
      result.fail += 1;
      result.errors.push(`${name}: ${err.message}`);
    }
  }
  return result;
}

module.exports = {
  UPLOAD_DIR,
  stripOrigin,
  originalRel,
  publicThumb,
  publicDisplay,
  publicOriginal,
  storedUploadPath,
  writeVariants,
  backfillUploadVariants,
};
