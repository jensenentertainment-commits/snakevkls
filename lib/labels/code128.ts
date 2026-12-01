/* Code 128 symbol widths, in symbol-value order (ISO/IEC 15417). */
const patterns = (
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 " +
  "221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 " +
  "221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 " +
  "212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 " +
  "231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 " +
  "231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 " +
  "314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 " +
  "112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 " +
  "111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 " +
  "214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 " +
  "114131 311141 411131 211412 211214 211232 2331112"
).split(" ");

export const CODE128_MODULE_MM = 4 * 25.4 / 300;
export const CODE128_QUIET_MODULES = 10;

export function isPrintableBarcode(value: string) {
  return value.trim().length > 0 && value.length <= 120 && !/[^ -~]/.test(value);
}

export function code128(value: string) {
  if (!isPrintableBarcode(value)) return null;
  // Use set C for digit pairs. For odd-length numeric codes encode the first digit in set B.
  const digits = /^[0-9]{4,}$/.test(value);
  const setC = digits && value.length % 2 === 0;
  const symbols = [setC ? 105 : 104];
  if (digits) {
    const offset = value.length % 2;
    if (offset) symbols.push(value.charCodeAt(0) - 32, 99);
    for (let i = offset; i < value.length; i += 2) symbols.push(Number(value.slice(i, i + 2)));
  } else {
    for (const char of value) symbols.push(char.charCodeAt(0) - 32);
  }
  const checksum = symbols.reduce((sum, symbol, index) => sum + symbol * Math.max(1, index), 0) % 103;
  symbols.push(checksum, 106);
  const bars: { x: number; width: number }[] = [];
  let x = CODE128_QUIET_MODULES;
  for (const symbol of symbols) {
    Array.from(patterns[symbol], Number).forEach((width, index) => {
      if (index % 2 === 0) bars.push({ x, width });
      x += width;
    });
  }
  const modules = x + CODE128_QUIET_MODULES;
  return { bars, modules, widthMm: modules * CODE128_MODULE_MM };
}

export function code128FitsLabel(symbol: ReturnType<typeof code128>, labelWidthMm: number) {
  return symbol !== null && symbol.widthMm + 6 <= labelWidthMm;
}
