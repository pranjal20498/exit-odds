/* Each scene derives its poses, numbers and highlights from the playhead. */
function drawExitOdds(context, seconds) {
  const ctx = context;
  const paper = '#f6f4ee';
  const white = '#fffefb';
  const ink = '#151928';
  const muted = '#555969';
  const line = '#d4d2ca';
  const accent = '#2545cd';
  const accentTint = '#e5eaff';
  const font = 'system-ui, sans-serif';
  const background = () => {
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, 1920, 1080);
  };
  const box = (x, y, w, h, fill, border) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 22);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (border) { ctx.strokeStyle = border; ctx.lineWidth = 3; ctx.stroke(); }
  };
  const text = (value, x, y, fontSize, options = {}) => {
    const { color = ink, bold = false, align = 'left' } = options;
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = color;
    ctx.font = `${bold ? '700' : '500'} ${fontSize}px ${font}`;
    ctx.fillText(value, x, y);
  };
  const stroke = (points, color = ink, width = 11) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.stroke();
  };
  const ring = (x, y, radius, color = ink, width = 10, fill) => {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  const ease = value => {
    const u = Math.min(1, Math.max(0, value));
    return 1 - (1 - u) ** 3;
  };
  const fadeIn = (time, at, content, speed = 0.42) => {
    const progress = ease((time - at) / speed);
    if (!progress) return;
    ctx.save();
    ctx.globalAlpha *= progress;
    ctx.translate(0, (1 - progress) * 20);
    content();
    ctx.restore();
  };
  const actor = (x, floor, time, reach = 0, look = 1) => {
    const offset = Math.sin(time * 3) * 4;
    const arm = 65 * reach;
    const blink = Math.floor((time + 1.7) * 8) % 31 === 0;
    ctx.save();
    ctx.translate(x, floor);
    ctx.scale(look, 1);
    stroke([[-95, 6], [110, 6]], line, 5);
    ring(offset, -271, 47, ink, 11, white);
    stroke([[offset + 17, -274], [offset + (blink ? 26 : 20), blink ? -274 : -280]], ink, blink ? 4 : 7);
    stroke([[offset + 28, -255], [offset + 42, -257]], ink, 4);
    stroke([[0, -224], [0, -92]]);
    stroke([[0, -93], [-55, -9], [-77, -9]]);
    stroke([[0, -93], [48, -9], [68, -9]]);
    stroke([[0, -205], [-55, -147], [-43 - 9 * reach, -116]]);
    stroke([[0, -203], [46, -158 - arm * 0.5], [82 + arm, -138 - arm]]);
    ctx.restore();
  };
  const token = (x, y, scale, withCheck = false) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ring(0, 0, 35, accent, 5, accentTint);
    if (withCheck) stroke([[-14, 1], [-2, 13], [16, -13]], ink, 6);
    else text('$', 0, 17, 47, { align: 'center', bold: true });
    ctx.restore();
  };
  const bar = (x, y, w, h, lots, filled, threshold = false) => {
    const cell = w / lots;
    const gap = cell < 13 ? 2 : 4;
    for (let i = 0; i < lots; i++) {
      ctx.fillStyle = i < filled ? accent : '#dedfe7';
      ctx.fillRect(x + cell * i, y, cell - gap, h);
    }
    if (threshold) {
      const mark = x + w * 0.8;
      stroke([[mark, y - 14], [mark, y + h + 13]], ink, 5);
      text('56 SOL', mark, y - 23, 29, { bold: true, align: 'center' });
    }
  };
  const heading = (section, title) => {
    text(section, 146, 153, 31, { color: accent, bold: true });
    text(title, 146, 258, 73, { bold: true });
  };

  background();
  const time = Math.max(0, Math.min(21.99, seconds));
  if (time < 4.2) {
    heading('THE POSITION', 'What if your SOL exit only partly fills?');
    actor(344, 858, time, ease(time / 1.4) * 0.55);
    fadeIn(time, 0.3, () => {
      box(570, 372, 1130, 435, white, line);
      text('Before the release', 635, 469, 39, { color: muted });
      text('100 SOL long', 635, 570, 83, { bold: true });
      bar(642, 624, 985, 75, 100, Math.round(ease((time - 0.55) / 1.3) * 100));
      text('$60 reference price', 646, 767, 38, { color: muted });
    });
  } else if (time < 9.1) {
    const t = time - 4.2;
    heading('THE FUNDED QUOTE', 'Choose how much SOL to keep.');
    actor(322, 876, t, ease((t - 0.75) / 0.5));
    fadeIn(t, 0, () => {
      box(555, 373, 1125, 195, white, line);
      text('Keep 100 SOL', 625, 459, 63, { bold: true });
      text('Hold the whole position', 628, 520, 36, { color: muted });
      text('$35', 1595, 456, 67, { bold: true, align: 'right' });
    });
    fadeIn(t, 0.55, () => {
      const selected = t > 1.35;
      box(555, 595, 1125, 225, selected ? accentTint : white, selected ? accent : line);
      text('Keep 70 SOL', 625, 686, 63, { bold: true });
      text('$21 claim + up to $8 to trim 30 SOL', 628, 758, 37, { color: muted });
      text('Up to $29', 1595, 685, 58, { bold: true, align: 'right' });
      if (selected) token(1630, 773, 0.65, true);
    });
  } else if (time < 13.6) {
    const t = time - 9.1;
    heading('TWO WALLET SIGNATURES', 'Lock the claim, then send the exit.');
    actor(312, 885, t, ease((t - 0.38) / 0.85));
    actor(1577, 885, t + 0.22, ease((t - 1.36) / 0.45), -1);
    fadeIn(t, 0.05, () => {
      box(538, 360, 820, 212, white, line);
      text('Before the window', 585, 432, 33, { color: accent, bold: true });
      text('Trim 30 SOL and buy the claim', 585, 506, 48, { bold: true });
      token(1290, 431, 0.7, true);
    });
    fadeIn(t, 1.16, () => {
      box(538, 600, 820, 238, accentTint, accent);
      text('During the 30-second window', 585, 671, 33, { color: accent, bold: true });
      text('Send the 70 SOL exit', 585, 744, 48, { bold: true });
      text('$59.88 sell floor', 587, 801, 34, { color: muted });
      token(1290, 671, 0.7, true);
    });
  } else {
    const t = time - 13.6;
    heading('THE FILL RECEIPT', 'Same order. Two possible outcomes.');
    actor(302, 883, t, ease((t - 0.9) / 0.7) * 0.7);
    fadeIn(t, 0, () => {
      box(533, 349, 1214, 282, white, line);
      text('Thin book', 591, 414, 41, { bold: true });
      bar(595, 481, 808, 54, 70, Math.round(ease((t - 0.58) / 0.9) * 42), true);
      text('42 SOL filled · 28 SOL open', 595, 592, 33, { bold: true });
      text('$70 paid', 1694, 592, 52, { bold: true, align: 'right', color: accent });
    });
    fadeIn(t, 1.9, () => {
      box(533, 666, 1214, 282, white, line);
      text('Deep book', 591, 731, 41, { bold: true });
      bar(595, 794, 808, 54, 70, Math.round(ease((t - 2.13) / 0.9) * 64), true);
      text('64 SOL filled · 6 SOL open', 595, 909, 33, { bold: true });
      text('$0 paid', 1694, 909, 52, { bold: true, align: 'right' });
    });
  }
  const stage = time < 4.2 ? 0 : time < 9.1 ? 1 : time < 13.6 ? 2 : 3;
  for (let i = 0; i < 4; i++) stroke([[146 + i * 66, 1009], [196 + i * 66, 1009]], i <= stage ? accent : line, 6);
}

if (typeof module !== 'undefined') module.exports = { drawExitOdds };
