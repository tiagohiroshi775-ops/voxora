'use strict';

const sharp = require('sharp');
sharp.cache({memory:32, files:0, items:64});
sharp.concurrency(2);
const maxBytes = 5 * 1024 * 1024;
const maxPixels = 16_000_000;
const formats = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpeg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
]);
let active = 0;

async function readImage(req, fail) {
  const mime = req.headers['content-type'];
  const format = formats.get(mime);
  if (!format || req.headers['content-encoding']) fail(415, 'Formato de imagem não permitido.');
  if (Number(req.headers['content-length']) > maxBytes) fail(413, 'Imagem excede 5 MiB.');
  if (active >= 4) fail(429, 'Processamento de imagens ocupado.');
  active++;
  const deadline = setTimeout(() => req.destroy(), 15_000);
  try {
    const chunks = [];
    let size = 0;
    // Preserve the socket long enough to return a 413 for chunked requests.
    for await (const chunk of req.iterator({destroyOnReturn: false})) {
      size += chunk.length;
      if (size > maxBytes) fail(413, 'Imagem excede 5 MiB.');
      chunks.push(chunk);
    }
    clearTimeout(deadline);
    let bytes;
    try {
      const image = sharp(Buffer.concat(chunks), {
        animated: true, failOn: 'warning', limitInputPixels: maxPixels,
      });
      const meta = await image.metadata();
      if (meta.format !== format || !meta.width || !meta.height ||
          meta.width > 4096 || (meta.pageHeight || meta.height) > 4096 ||
          (meta.pages || 1) > 120 ||
          meta.width * (meta.pageHeight || meta.height) * (meta.pages || 1) > maxPixels) {
        fail(400, 'Imagem inválida ou dimensões acima do limite.');
      }
      bytes = await image.rotate().toFormat(format).timeout({seconds: 5}).toBuffer();
    } catch (error) {
      if (error.status) throw error;
      fail(400, 'Imagem inválida.');
    }
    if (bytes.length > maxBytes) fail(413, 'Imagem processada excede 5 MiB.');
    return {mime, bytes};
  } finally {
    clearTimeout(deadline);
    active--;
  }
}

async function sanitizeAvatar(bytes, fail) {
  if (active >= 4) fail(429, 'Processamento de imagens ocupado.');
  active++;
  try {
    const image = sharp(bytes, {failOn:'warning', limitInputPixels:1_048_576});
    if ((await image.metadata()).format !== 'jpeg') fail(400, 'Foto inválida.');
    const sanitized = await image.rotate().resize({
      width:384, height:384, fit:'inside', withoutEnlargement:true,
    }).jpeg({quality:82}).timeout({seconds:5}).toBuffer();
    if (sanitized.length > 120_000) fail(400, 'Foto inválida ou muito grande.');
    return sanitized;
  } catch (error) {
    if (error.status) throw error;
    fail(400, 'Foto inválida.');
  } finally {
    active--;
  }
}

module.exports = {readImage, sanitizeAvatar};
