export type FoxFrame = readonly string[];

export interface FoxSprite {
  readonly name: string;
  readonly frames: readonly FoxFrame[];
  readonly ms: number;
}

export const FOX_PALETTE: Readonly<Record<string, string>> = {
  O: '#f08a3c',
  D: '#b4531c',
  W: '#fff1dc',
  K: '#2b1b17',
  L: '#ffffff',
  S: '#eef3fa',
  G: '#9fb0c8',
  B: '#9a6438',
  b: '#5e3b22',
};

export interface PixelRun {
  x: number;
  y: number;
  width: number;
  colour: string;
}

export function pixelRuns(frame: FoxFrame): PixelRun[] {
  const runs: PixelRun[] = [];
  for (const [y, row] of frame.entries()) {
    let x = 0;
    while (x < row.length) {
      const letter = row.charAt(x);
      let end = x + 1;
      while (row.charAt(end) === letter) end++;
      const colour = FOX_PALETTE[letter];
      if (colour !== undefined) runs.push({ x, y, width: end - x, colour });
      x = end;
    }
  }
  return runs;
}

const grid = (s: string): FoxFrame => s.trim().split('\n');
const swap = (rows: FoxFrame, r: number, row: string): FoxFrame =>
  rows.map((x, i) => (i === r ? row : x));
const blank = (w: number, h: number): FoxFrame => Array.from({ length: h }, () => '.'.repeat(w));

type Layer = readonly [FoxFrame, number, number];

function stack(w: number, h: number, layers: readonly Layer[]): FoxFrame {
  const out = Array.from({ length: h }, () => Array.from({ length: w }, () => '.'));
  for (const [rows, x0, y0] of layers) {
    for (const [y, row] of rows.entries()) {
      const line = out[y0 + y];
      if (!line) continue;
      for (let x = 0; x < row.length && x0 + x < w; x++) {
        const c = row.charAt(x);
        if (c !== '.') line[x0 + x] = c;
      }
    }
  }
  return out.map((r) => r.join(''));
}

const put = (rows: FoxFrame, points: readonly (readonly [number, number])[], c: string) =>
  stack(rows[0]?.length ?? 0, rows.length, [
    [rows, 0, 0],
    ...points.map(([x, y]) => [[c], x, y] as const),
  ]);

const face = grid(`
..K..........K..
..KD........DK..
..DWD......DWD..
..DWOD....DOWD..
..DOOODDDDOOOD..
.DOOOOOOOOOOOOD.
DOOOOOOOOOOOOOOD
DOOOKLOOOOKLOOOD
DOOOKKOOOOKKOOOD
DWWOOOOOOOOOOWWD
.DWWWOOOOOOWWWD.
..DWWWWOOWWWWD..
...DWWWKKWWWD...
....DDWWWWDD....
......DDDD......
`);
const eyes = (top: string, low: string) => swap(swap(face, 7, top), 8, low);
const blink = eyes('DOOOOOOOOOOOOOOD', 'DOOOKKOOOOKKOOOD');
const lookL = eyes('DOOKLOOOOKLOOOOD', 'DOOKKOOOOKKOOOOD');
const lookR = eyes('DOOOOKLOOOOKLOOD', 'DOOOOKKOOOOKKOOD');
const ears = (f: FoxFrame, top: string, low: string) => swap(swap(f, 0, top), 1, low);
const flick = ears(face, '..K.............', '..KD.........DKK');
const happy = eyes('DOOOKOOOOOOKOOOD', 'DOOKOKOOOOKOKOOD');

const BODY = grid(`
......DDDDDD......
....DDOOOOOODD....
..DDOOOOOOOOOODD..
.DOOOOOOOOOOOOOOD.
DOOOOOOOOOOOOOOOOD
DOOOOOOOOOOOOOOOOD
DOOOOOOOOOOOOOOOOD
DOOOOOOOOOOOOOOOOD
DOOOOOOOOOOOOOOOOD
DOOOOOOOOOOOOOOOOD
`);
const BODY_UP = ['.....DDDDDDDD.....', ...BODY.slice(1)];
const TAIL = grid(`
.DWWDDDDDDDDDDDDDDDDDDDDDDD.
DWWWOOOOOOOOOOOOOOOOOOOOOOD.
DWWWWOOOOOOOOOOOOOOOOOOOODD.
.DDDDDDDDDDDDDDDDDDDDDDDDD..
`);
const HEAD = blink.slice(0, 14);
const HEAD_FLICK = ears(HEAD, '..K.............', '..KD.........DKK');
const asleep = (body: FoxFrame, head: FoxFrame) =>
  stack(28, 17, [
    [body, 10, 3],
    [TAIL, 0, 13],
    [head, 0, 0],
  ]);
const bigA = asleep(BODY, HEAD);
const bigB = asleep(BODY_UP, HEAD);
const bigC = asleep(BODY, HEAD_FLICK);
const SLEEP_BIG = [bigA, bigA, bigB, bigB, bigA, bigA, bigC, bigA];
const Z3 = grid(`
GGG
..G
.G.
GGG
`);
const Z4 = grid(`
GGGG
..G.
.G..
GGGG
`);
const Z5 = grid(`
GGGGG
...G.
..G..
.G...
GGGGG
`);
const z3: Layer = [Z3, 14, 6];
const z4: Layer = [Z4, 18, 3];
const z5: Layer = [Z5, 23, 0];
const ZS: readonly (readonly Layer[])[] = [
  [],
  [z3],
  [z3],
  [z3, z4],
  [z3, z4, z5],
  [z4, z5],
  [z5],
  [],
];

const RUN_BODY = grid(`
................K...K...
...............DKD.DKD..
.WW............DOOOOOD..
WWWO..........DOOOOKLD..
WWOOO.........DOOOOKKOWK
.DOOOO.......DOOOOOOWWD.
..DOOOO......DOOOOWWWD..
...DOOOODDDDDOOOWWWD....
....DOOOOOOOOOOOWWD.....
.....DOOOOOOOOOOOD......
`);
const TAIL_LOW = ['WW...', 'WWWOO'];
const tailLow = RUN_BODY.map((r, i) =>
  i >= 2 && i <= 4 ? (['.....', ...TAIL_LOW][i - 2] ?? '') + r.slice(5) : r,
);
const LEG_REACH = grid(`
......DO......OD........
.....DO........OD.......
....KK..........KK......
...KK............KK.....
`);
const LEG_PASS = grid(`
.......DO....DO.........
.......KK....KK.........
.......KK....KK.........
.......KK....KK.........
`);
const LEG_TUCK = [
  '........DO..OD..........',
  '.........KKKK...........',
  '........KK..KK..........',
  '........................',
];
const ROW24 = '.'.repeat(24);
const run = [
  [ROW24, ...RUN_BODY, ...LEG_REACH],
  [ROW24, ...RUN_BODY, ...LEG_PASS],
  [...tailLow, ...LEG_TUCK, ROW24],
  [ROW24, ...tailLow, ...LEG_PASS],
];

const SNIFF_BODY = grid(`
.WW.....................
WWWO....................
WWOOO...................
.DOOOO........K...K.....
..DOOOO......DKD.DKD....
...DOOOODDDDDOOOOOOD....
....DOOOOOOOOOOOOKLOD...
.....DOOOOOOOOOOOKKOOD..
......DOOOOOOOOOWWWOOWD.
.......DDOOOOOODDDWWWWWK
`);
const SNIFF_HEAD_DOWN = swap(
  swap(SNIFF_BODY, 8, '......DOOOOOOOOOWWWOOD..'),
  9,
  '.......DDOOOOOODDDWWWWWD',
);
const WALK = [
  grid(`
........KK.....KK.......
.......KK.......KK......
.......KK.......KK......
`),
  grid(`
.........KK...KK........
.........KK...KK........
.........KK...KK........
`),
];
const walk = (i: number) => WALK[i % 2] ?? [];
const sniff = (body: FoxFrame, step: number) => [...body, ...walk(step), 'G'.repeat(24)];

const HOLE = grid(`
................bbbbbb..
GGGGGGGGGGGGGGGbBBBBBBbG
`);
const CLODS: readonly (readonly (readonly [number, number])[])[] = [
  [
    [3, 2],
    [6, 0],
  ],
  [
    [1, 4],
    [4, 1],
    [7, 3],
  ],
  [
    [2, 1],
    [5, 5],
  ],
  [
    [0, 3],
    [3, 0],
    [6, 2],
  ],
];
const dig = (i: number) =>
  put(
    stack(24, 16, [
      [SNIFF_HEAD_DOWN, 0, 2],
      [walk(i), 0, 12],
      [HOLE, 0, 14],
    ]),
    CLODS[i] ?? [],
    'B',
  );

const sorry = [
  '................',
  '................',
  'KDD..........DDK',
  '.DWWD......DWWD.',
  '..DWOODDDDOOWD..',
  ...face.slice(5, 7),
  'DOOODDOOOODDOOOD',
  'DOOOKKOOOOKKOOOD',
  ...face.slice(9),
];
const sorryLook = swap(sorry, 8, 'DOOKKOOOOKKOOOOD');

const tall = (f: FoxFrame) => [...f.slice(0, 3), ...f.slice(2)];
const settled = ['.'.repeat(16), ...face];

const LEDGE = 'G'.repeat(20);
const peek = (f: FoxFrame, v: number) => [
  ...blank(20, 10 - v),
  ...f.slice(0, v).map((r) => `..${r}..`),
  LEDGE,
];

const TILTED = grid(`
...K.............
...KD.........K..
...DWD.......DK..
...DWOD.....DWD..
...DOOODDDDDOWD..
..DOOOOOOOOOOOOD.
.DOOOOOOOOOOOOOOD
.DOOOKLOOOOOOOOOD
.DOOOKKOOOOKLOOOD
.DWWOOOOOOOKKOWWD
.DWWWOOOOOOWWWD..
..DWWWWOOWWWWD...
...DWWWKKWWWD....
....DDWWWWDD.....
......DDDD.......
`);
const QUESTION = grid(`
.GGG.
G...G
...G.
..G..
.....
..G..
`);
const tiltBlink = swap(
  swap(swap(TILTED, 7, '.DOOOOOOOOOOOOOOD'), 8, '.DOOOKKOOOOOOOOOD'),
  9,
  '.DWWOOOOOOOKKOWWD',
);
const tilted = (f: FoxFrame, asking = false) =>
  stack(
    24,
    15,
    asking
      ? [
          [f, 0, 0],
          [QUESTION, 18, 0],
        ]
      : [[f, 0, 0]],
  );
const straight = (f: FoxFrame) => stack(24, 15, [[f, 1, 0]]);

const BUBBLE = grid(`
..GGGGGGGGGG..
.GSSSSSSSSSSG.
GSSSSSSSSSSSSG
GSSSSSSSSSSSSG
GSSSSSSSSSSSSG
GSSSSSSSSSSSSG
.GSSSSSSSSSSG.
..GGGGGGGGGG..
`);
const bubble = (n: number) =>
  put(
    BUBBLE,
    Array.from({ length: n }, (_, i) => 3 + i * 3).flatMap((x) => [
      [x, 3] as const,
      [x + 1, 3] as const,
      [x, 4] as const,
      [x + 1, 4] as const,
    ]),
    'K',
  );
const TRAIL = grid(`
.GG
GSG
GG.
`);
const lookUp = swap(
  swap(swap(face, 6, 'DOOOOKLOOOOKLOOD'), 7, 'DOOOOKKOOOOKKOOD'),
  8,
  'DOOOOOOOOOOOOOOD',
);
const ponder = (f: FoxFrame, n: number) =>
  stack(31, 20, [
    [f, 0, 5],
    [TRAIL, 15, 9],
    [bubble(n), 17, 0],
  ]);

const MAP = grid(`
bbbbbbbbbbbbbbbbbbbb
bWWWWWWWWWWWWWWWWWWb
bWGGWWWWWWWWWWWKWKWb
bWGGGWWBWBWBWWWWKWWb
bWWGWBWWWWWWWBWKWKWb
bWWWWBWWWWWWWWBWWWWb
bWWWWWWWWWWWWWWWWWWb
bbbbbbbbbbbbbbbbbbbb
`);
const eyesDown = (top: string, low: string) =>
  swap(swap(swap(face, 7, 'DOOOOOOOOOOOOOOD'), 8, top), 9, low);
const down = eyesDown('DOOOKLOOOOKLOOOD', 'DWWOKKOOOOKKOWWD');
const downL = eyesDown('DOOKLOOOOKLOOOOD', 'DWWKKOOOOKKOOWWD');
const downR = eyesDown('DOOOOKLOOOOKLOOD', 'DWWOOKKOOOOKKWWD');
const overMap = (f: FoxFrame) =>
  stack(20, 19, [
    [f, 2, 0],
    [MAP, 0, 11],
    [['KK'], 3, 10],
    [['KK'], 15, 10],
  ]);

const ENVELOPE = grid(`
GGGGGGG
GGLLLGG
GLGLGLG
GLLGLLG
GGGGGGG
`);

const SPARK = grid(`
.O.
OLO
.O.
`);
function hop(y: number, shadow: number, sparks: readonly (readonly [number, number])[]) {
  const f = stack(22, 20, [[happy, 3, y], ...sparks.map(([x, sy]) => [SPARK, x, sy] as const)]);
  const pad = (22 - shadow) >> 1;
  return swap(f, 19, '.'.repeat(pad) + 'G'.repeat(shadow) + '.'.repeat(22 - pad - shadow));
}

const squint = swap(
  swap(swap(face, 6, 'DOOKOOOOOOOOKOOD'), 7, 'DOOOKOOOOOOKOOOD'),
  8,
  'DOOKOOOOOOOOKOOD',
);
const shake = (f: FoxFrame, x: number, drops: readonly (readonly [number, number])[]) =>
  put(stack(22, 15, [[f, x, 0]]), drops, 'G');
const leanL = ears(squint, '.K.............K', '.KD...........DK');
const leanR = ears(squint, 'K.............K.', 'KD...........DK.');

export const FOX_FACE: FoxSprite = {
  name: 'face',
  frames: [face],
  ms: 0,
};

export const FOX_BLINKER: FoxSprite = {
  name: 'blinker',
  frames: [
    face,
    face,
    face,
    face,
    face,
    blink,
    face,
    face,
    lookL,
    lookL,
    face,
    lookR,
    lookR,
    face,
    face,
    flick,
    face,
    flick,
    face,
    face,
    blink,
    face,
  ],
  ms: 170,
};

export const FOX_HAPPY: FoxSprite = {
  name: 'happy',
  frames: [happy, happy, happy, face],
  ms: 500,
};

export const FOX_SLEEP: FoxSprite = {
  name: 'sleep',
  frames: SLEEP_BIG.map((f, i) => stack(28, 25, [[f, 0, 8], ...(ZS[i] ?? [])])),
  ms: 500,
};

export const FOX_SNIFF: FoxSprite = {
  name: 'sniff',
  frames: [
    sniff(SNIFF_BODY, 0),
    sniff(SNIFF_HEAD_DOWN, 1),
    sniff(SNIFF_BODY, 0),
    sniff(SNIFF_BODY, 1),
  ],
  ms: 200,
};

export const FOX_DIG: FoxSprite = {
  name: 'dig',
  frames: [0, 1, 2, 3].map(dig),
  ms: 150,
};

export const FOX_SORRY: FoxSprite = {
  name: 'sorry',
  frames: [sorry, sorry, sorry, sorry, sorryLook, sorryLook, sorry, sorry],
  ms: 350,
};

export const FOX_PERK: FoxSprite = {
  name: 'perk',
  frames: [
    settled,
    settled,
    settled,
    tall(face),
    tall(face),
    tall(lookR),
    tall(lookR),
    tall(face),
    tall(blink),
    tall(face),
    settled,
    settled,
  ],
  ms: 260,
};

export const FOX_PEEK: FoxSprite = {
  name: 'peek',
  frames: [
    peek(face, 0),
    peek(face, 0),
    peek(face, 0),
    peek(face, 2),
    peek(face, 5),
    peek(face, 8),
    peek(face, 10),
    peek(face, 10),
    peek(lookL, 10),
    peek(lookL, 10),
    peek(face, 10),
    peek(lookR, 10),
    peek(lookR, 10),
    peek(blink, 10),
    peek(face, 10),
    peek(face, 10),
    peek(face, 8),
    peek(face, 5),
    peek(face, 2),
    peek(face, 0),
  ],
  ms: 160,
};

export const FOX_TILT: FoxSprite = {
  name: 'tilt',
  frames: [
    straight(face),
    straight(face),
    straight(face),
    tilted(TILTED),
    tilted(TILTED, true),
    tilted(TILTED, true),
    tilted(TILTED, true),
    tilted(tiltBlink, true),
    tilted(TILTED, true),
    tilted(TILTED, true),
    straight(face),
    straight(blink),
  ],
  ms: 280,
};

export const FOX_PONDER: FoxSprite = {
  name: 'ponder',
  frames: [
    ponder(lookUp, 0),
    ponder(lookUp, 1),
    ponder(lookUp, 2),
    ponder(lookUp, 3),
    ponder(lookUp, 3),
    ponder(face, 3),
    ponder(blink, 0),
    ponder(face, 0),
  ],
  ms: 380,
};

export const FOX_MAP: FoxSprite = {
  name: 'map',
  frames: [
    downL,
    downL,
    down,
    downR,
    downR,
    down,
    downL,
    downL,
    down,
    downR,
    downR,
    blink,
    face,
    face,
  ].map(overMap),
  ms: 260,
};

export const FOX_CARRY: FoxSprite = {
  name: 'carry',
  frames: run.map((f, i) =>
    stack(29, 15, [
      [f, 0, 0],
      [ENVELOPE, 22, (i === 2 ? 0 : 1) + 5],
    ]),
  ),
  ms: 110,
};

export const FOX_HOP: FoxSprite = {
  name: 'hop',
  frames: [
    hop(4, 12, []),
    hop(4, 12, []),
    hop(2, 10, [[0, 2]]),
    hop(0, 8, [
      [0, 2],
      [19, 4],
    ]),
    hop(0, 8, [
      [19, 4],
      [1, 10],
    ]),
    hop(2, 10, [
      [1, 10],
      [19, 12],
    ]),
    hop(4, 12, [[19, 12]]),
    hop(4, 12, []),
  ],
  ms: 160,
};

export const FOX_SHAKE: FoxSprite = {
  name: 'shake',
  frames: [
    shake(face, 3, []),
    shake(face, 3, []),
    shake(leanR, 2, [
      [20, 5],
      [21, 9],
    ]),
    shake(leanL, 4, [
      [1, 4],
      [0, 8],
      [21, 3],
    ]),
    shake(leanR, 2, [
      [21, 6],
      [19, 11],
      [1, 2],
    ]),
    shake(leanL, 4, [
      [0, 6],
      [2, 11],
      [20, 1],
    ]),
    shake(squint, 3, [
      [0, 1],
      [21, 0],
    ]),
    shake(face, 3, []),
    shake(face, 3, []),
    shake(blink, 3, []),
  ],
  ms: 120,
};
