import { memo, type ReactElement } from 'react';

// Each glyph is centered on a 19 × 15 dot grid.
const glyphs = {
  iphone: ['0111110','1100011','1001001','1000001','1000001','1000001','1000001','1000001','1011101','1100011','0111110'],
  android: ['1111111','1001001','1000001','1000001','1000001','1000001','1000001','1000001','1001001','1000001','1111111'],
  laptop: ['0111111111110','0100000000010','0100000000010','0100000000010','0100000000010','0100000000010','0111111111110','0000000000000','1111111111111'],
  desktop: ['0111111111110','1100000000011','1000000000001','1000000000001','1000000000001','1000000000001','1100000000011','0111111111110','0000001000000','0000111110000'],
};

function deviceType(model: string) {
  if (/android/i.test(model)) return 'android';
  if (/ios|iphone|ipad|mobile/i.test(model)) return 'iphone';
  if (/mac|laptop/i.test(model)) return 'laptop';
  return 'desktop';
}

function dotGrid(rows: string[]) {
  const xStart = Math.floor((19 - rows[0].length) / 2);
  const yStart = Math.floor((15 - rows.length) / 2);
  const lit: ReactElement[] = [];
  const dim: ReactElement[] = [];
  for (let y = 0; y < 15; y++) {
    for (let x = 0; x < 19; x++) {
      const on = rows[y - yStart]?.[x - xStart] === '1';
      const dots = on ? lit : dim;
      dots.push(<circle key={y * 19 + x} cx={9 + x * 4} cy={9 + y * 4} r={on ? 1.62 : 1.04} />);
    }
  }
  return (
    <svg className="absolute inset-[4%] w-[92%]" viewBox="0 0 90 74">
      <g fill="#0f132e" opacity=".29">{dim}</g>
      <g fill="#fffffa" className="drop-shadow-[0_0_1px_#ffffffb3]">{lit}</g>
    </svg>
  );
}

const icons = {
  iphone: dotGrid(glyphs.iphone),
  android: dotGrid(glyphs.android),
  laptop: dotGrid(glyphs.laptop),
  desktop: dotGrid(glyphs.desktop),
};

const colors = {
  iphone: 'from-[#ffb262] to-[#d45567]',
  android: 'from-[#8fd7b4] to-[#228a7f]',
  laptop: 'from-[#9986fa] to-[#684495]',
  desktop: 'from-[#62cef6] to-[#4663cf]',
};

const defaultWidth = 'w-[35px] xs:w-10 desktop:w-[clamp(52px,8cqw,70px)] short:max-w-[54px]';

export default memo(function DeviceIcon({ model, width = defaultWidth }: { model: string; width?: string }) {
  const type = deviceType(model);
  return (
    <span
      aria-hidden="true"
      className={`relative aspect-[1.19] flex-none rounded-[26%/31%] bg-[#f5f5f5] shadow-device
        after:absolute after:inset-[6%] after:rounded-[23%/27%] after:bg-gloss after:shadow-gloss ${width}`}
    >
      <span className={`absolute inset-[2.5%] rounded-[inherit] bg-linear-151/srgb to-85% shadow-face ${colors[type]}`} />
      {icons[type]}
    </span>
  );
});
