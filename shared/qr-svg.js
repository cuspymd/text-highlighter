// Draws a QR code as an SVG element, with the vendored Nayuki generator. Only
// the settings page loads this, so the generator never reaches web pages.
import qrcodegen from './vendor/qrcodegen.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// The blank margin a scanner needs around the code, in modules (the standard's 4).
const QUIET_ZONE = 4;

const textEncoder = new TextEncoder();

/**
 * The QR code for a text made of an address part, stored as bytes, and an
 * uppercase part, stored in alphanumeric mode. Either part may be empty.
 */
export function encodeQr({ bytes = '', alphanumeric = '' }) {
  const { QrCode, QrSegment } = qrcodegen;
  const segments = [];
  if (bytes) segments.push(QrSegment.makeBytes([...textEncoder.encode(bytes)]));
  if (alphanumeric) segments.push(QrSegment.makeAlphanumeric(alphanumeric));
  return QrCode.encodeSegments(segments, QrCode.Ecc.MEDIUM);
}

/**
 * An <svg> of `qr`, dark modules on white whatever the page theme: scanners
 * read dark-on-light, and a dark-theme inversion fails on many phones.
 */
export function createQrSvg(qr, { label = '' } = {}) {
  const size = qr.size + QUIET_ZONE * 2;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  if (label) svg.setAttribute('aria-label', label);

  const background = document.createElementNS(SVG_NS, 'rect');
  background.setAttribute('width', String(size));
  background.setAttribute('height', String(size));
  background.setAttribute('fill', '#ffffff');
  svg.appendChild(background);

  const parts = [];
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.getModule(x, y)) parts.push(`M${x + QUIET_ZONE},${y + QUIET_ZONE}h1v1h-1z`);
    }
  }
  const modules = document.createElementNS(SVG_NS, 'path');
  modules.setAttribute('d', parts.join(''));
  modules.setAttribute('fill', '#000000');
  svg.appendChild(modules);

  return svg;
}
