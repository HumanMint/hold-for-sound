// Two full-scale samples within a millisecond, even across blocks. The positive
// limit of a 16-bit input is one step short of 1.
export function clipDetector(rate) {
  let since = Infinity;
  return (sample) => {
    since++;
    if (Math.abs(sample) < 32767 / 32768) return false;
    const clipped = since <= rate / 1000;
    since = 0;
    return clipped;
  };
}
