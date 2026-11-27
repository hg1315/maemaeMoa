// 트리맵 배치 계산(squarified treemap, Bruls·Huizing·van Wijk 2000). 화면 요소를 만들지 않는 순수 함수만 둔다.
// 값 목록과 사각형을 받아 칸 좌표를 돌려준다. 칸 넓이는 값에 비례하고, 칸들은 겹치지 않고 사각형을 꽉 채운다.

function positive(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/**
 * values: 숫자 배열(0 이하·숫자 아님은 넓이 0인 칸). rect: {x, y, w, h}.
 * 반환: 입력과 같은 순서의 [{x, y, w, h}]. 큰 값부터 놓아 가며 칸의 가로세로 비가 1에 가깝게 줄을 나눈다.
 */
export function squarify(values, rect) {
  const out = values.map(() => ({ x: rect.x, y: rect.y, w: 0, h: 0 }));
  const order = [];
  let total = 0;
  values.forEach((v, i) => {
    if (positive(v)) {
      order.push(i);
      total += v;
    }
  });
  if (!order.length || !(rect.w > 0) || !(rect.h > 0)) return out;
  order.sort((a, b) => values[b] - values[a] || a - b); // 같은 값이면 입력 순서(안정 정렬)
  const scale = (rect.w * rect.h) / total;
  const areas = order.map((i) => values[i] * scale);

  let free = { ...rect };
  let row = [];
  let rowSum = 0;
  let next = 0;
  while (next < areas.length) {
    const side = Math.min(free.w, free.h);
    if (!row.length || worst(areas, row, rowSum, next, side) <= worst(areas, row, rowSum, -1, side)) {
      row.push(next);
      rowSum += areas[next];
      next += 1;
    } else {
      free = placeRow(areas, order, row, rowSum, free, out, false);
      row = [];
      rowSum = 0;
    }
  }
  placeRow(areas, order, row, rowSum, free, out, true);
  return out;
}

/** 줄(row)의 가장 길쭉한 칸의 가로세로 비. extra(≥0)면 그 칸을 더한 경우를 잰다. */
function worst(areas, row, rowSum, extra, side) {
  let max = 0;
  let min = Infinity;
  let sum = rowSum;
  for (const k of extra >= 0 ? [...row, extra] : row) {
    const a = areas[k];
    if (a > max) max = a;
    if (a < min) min = a;
  }
  if (extra >= 0) sum += areas[extra];
  const s2 = sum * sum;
  const w2 = side * side;
  return Math.max((w2 * max) / s2, s2 / (w2 * min));
}

/** 줄 하나를 남은 사각형의 짧은 쪽을 따라 놓고 남은 사각형을 돌려준다. last면 남은 사각형을 끝까지 채운다. */
function placeRow(areas, order, row, rowSum, free, out, last) {
  const vertical = free.w >= free.h; // 남은 사각형이 가로로 길면 왼쪽에 세로 줄을 놓는다.
  const along = vertical ? free.h : free.w;
  const thickness = last ? (vertical ? free.w : free.h) : rowSum / along;
  let offset = 0;
  row.forEach((k, index) => {
    // 마지막 칸이 남은 길이를 받아 부동소수점 오차로 틈이 생기지 않게 한다.
    const length = index === row.length - 1 ? along - offset : (areas[k] / rowSum) * along;
    out[order[k]] = vertical
      ? { x: free.x, y: free.y + offset, w: thickness, h: length }
      : { x: free.x + offset, y: free.y, w: length, h: thickness };
    offset += length;
  });
  return vertical
    ? { x: free.x + thickness, y: free.y, w: free.w - thickness, h: free.h }
    : { x: free.x, y: free.y + thickness, w: free.w, h: free.h - thickness };
}

/**
 * 칸의 짧은 변이 minSide보다 작아지는 값을 키운다(한 종목이 95%일 때 나머지가 선처럼 되지 않게).
 * 비율 하한만으로는 안 된다: 값이 둘이면 squarify는 전체 폭의 띠로 나누므로 1%짜리는 높이 몇 px의 선이 된다.
 * 그래서 실제로 배치해 보고 짧은 변이 모자란 칸의 값을 키워 다시 배치한다(한 번에 4배까지, rounds번).
 * 칸이 많아 모두 지킬 수 없으면 기준을 낮춘다(칸의 가로세로 비가 2쯤까지 되는 것을 감안해, 칸 하나에 돌아갈
 * 넓이의 35%를 정사각형으로 본 크기까지). 큰 값이 지나치게 줄지 않게 하려는 것이다.
 * 반환: {values, inflated}. inflated면 칸 넓이가 값과 정확히 비례하지 않으므로 화면에 밝힌다.
 */
export function inflateSmall(values, rect, minSide, rounds = 40) {
  let current = values.slice();
  const count = values.filter(positive).length;
  if (!count || !(rect.w > 0) || !(rect.h > 0)) return { values: current, inflated: false };
  const target = Math.min(minSide, Math.sqrt((0.35 * rect.w * rect.h) / count), rect.w, rect.h);
  let inflated = false;
  for (let round = 0; round < rounds; round += 1) {
    const cells = squarify(current, rect);
    let changed = false;
    current = current.map((v, i) => {
      if (!positive(v)) return v;
      const side = Math.min(cells[i].w, cells[i].h);
      if (side >= target * 0.98) return v;
      changed = true;
      return v * Math.min(4, target / Math.max(side, target / 4));
    });
    if (!changed) break;
    inflated = true;
  }
  return { values: current, inflated };
}
