import {INK} from "../model/board.js";

// 把某一遍的开口掩膜按整格平移；落在纸幅之外的格直接丢弃（移出纸边不印）。
export function shiftedMask(opening, width, height, shiftX, shiftY) {
  const mask = new Uint8Array(width * height);
  if (!shiftX && !shiftY) {
    mask.set(opening);
    return mask;
  }
  for (let y = 0; y < height; y++) {
    const targetY = y + shiftY;
    if (targetY < 0 || targetY >= height) continue;
    for (let x = 0; x < width; x++) {
      if (!opening[y * width + x]) continue;
      const targetX = x + shiftX;
      if (targetX >= 0 && targetX < width) mask[targetY * width + targetX] = 1;
    }
  }
  return mask;
}

export function openingMask(board) {
  const raw = board.rows.join("");
  const opening = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) opening[i] = raw[i] === INK ? 1 : 0;
  return opening;
}
