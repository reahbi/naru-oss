/**
 * naru (docs/specs/theming.md §6.4, P1): theme packs that come with naru, so the
 * Theme tab has a curated set right out of the box (수묵 · 냥이 코딩 · 단순한 화면 · 깊은 바다).
 * Plain theme.json data (checked by the same validatePack as a user's pack); bundled
 * pictures live under server/modules/theme/shipped/<id>/ on every computer, so they
 * are never copied from the hub. A user's pack with the same id wins.
 */
export const SHIPPED_PACKS: Record<string, unknown>[] = [
  {
    id: 'kitty-coding',
    name: { ko: '냥이 코딩', en: 'Kitty Coding' },
    base: 'warm',
    seed: { ground: '#F5F7FC', ink: '#3A3242', primary: '#6B7FE8', accent: '#EB7D9B', first: 'light', corners: 'round', surface: 'glass' },
    scenes: { firstScreen: 'landscape', providerLogo: 'colour', tabs: 'pill', wordmark: 'brush' },
    fonts: { heading: 'jua', brush: 'dongle', body: 'gowun-dodum' },
    character: { file: 'art/character.webp', mode: 'colour', small: 'art/character-small.webp' },
    art: {
      landscape: { file: 'art/landscape.webp', mode: 'photo', anchor: 'bottom-right' },
      chat: { file: 'art/chat.webp' },
      boat: { file: 'art/boat.png' },
    },
    runner: {
      defaultVariant: 'chibi-gears',
      variants: [
        {
          id: 'chibi-gears',
          label: { ko: '치비 4단 기어', en: 'Chibi 4-Gear' },
          idle: { file: 'art/chibi-idle.webp', frameWidth: 180, frameHeight: 132 },
          run: { file: 'art/chibi-trot.webp', frames: 10, frameWidth: 180, frameHeight: 132 },
          turbo: { file: 'art/chibi-turbo.webp', frames: 8, frameWidth: 180, frameHeight: 132 },
        },
        {
          id: 'glasses-watercolor',
          label: { ko: '보라 안경 수채화', en: 'Glasses Watercolor' },
          run: { file: 'art/glasses-run.webp', frames: 12, frameWidth: 180, frameHeight: 132 },
        },
        {
          id: 'real-ragdoll',
          label: { ko: '실물 랙돌', en: 'Real Ragdoll' },
          run: { file: 'art/real-run.webp', frames: 12, frameWidth: 180, frameHeight: 132 },
        },
      ],
    },
    icon: { mark: 'character', tile: 'background' },
    words: {
      en: {
        chatEmptyTitle: 'I warmed up the window seat',
        emptyDescription: 'Pick a chat or open a project on the left to start.',
        flowJournal: 'Kitty log',
        flowOnRiver: 'Typing paws',
        flowQuiet: 'Napping',
        flowQuietCount: 'Napping {{count}}',
        listLabel: 'Paws on keys',
        quiet: 'All quiet on the desk. Pick a project on the left.',
        verses: [
          ['Soft paws tap,', 'sweet code pops'],
          ['Write a line,', 'then purr along'],
          ['Fluffy tail up,', 'bugs run away'],
          ['Little keycaps,', 'big cozy dreams'],
        ],
      },
      ko: {
        chatEmptyTitle: '창가 자리 데워 놨어요',
        emptyDescription: '이어 갈 일을 고르거나, 왼쪽에서 새 작업을 열어 보세요.',
        flowJournal: '냥이 일지',
        flowOnRiver: '꾹꾹이 중',
        flowQuiet: '낮잠 중',
        flowQuietCount: '낮잠 자는 냥 {{count}}',
        listLabel: '지금 냥코딩 중',
        quiet: '키보드가 조용해요. 왼쪽에서 프로젝트를 고르면 냥이가 달려와요.',
        verses: [
          ['키보드 위에서', '오늘도 꾹꾹이 코딩'],
          ['한 줄 쓰고', '잠깐 골골송 한 곡'],
          ['말랑한 발바닥으로', '버그를 톡톡 잡아요'],
          ['꼬리 살랑이며', '천천히 만들어 가요'],
        ],
      },
    },
    credits: [
      { file: 'art/landscape.webp', source: 'server', by: null, license: null, url: null, service: null, prompt: null, date: '2026-12-02' },
      { file: 'art/chat.webp', source: 'server', by: null, license: null, url: null, service: null, prompt: null, date: '2026-12-02' },
      { file: 'art/character.webp', source: 'server', by: null, license: null, url: null, service: null, prompt: null, date: '2026-12-02' },
      { file: 'art/boat.png', source: 'server', by: null, license: null, url: null, service: null, prompt: null, date: '2026-12-03' },
    ],
  },
  {
    id: 'deep-sea',
    name: { ko: '깊은 바다', en: 'Deep sea' },
    base: 'warm',
    seed: { ground: '#121719', ink: '#E4E0D5', primary: '#8AA6B1', accent: '#D3A65E', first: 'dark', corners: 'round', surface: 'glass' },
    scenes: { flowMap: 'river' },
  },
];

export const isShippedPackId = (id: string): boolean => SHIPPED_PACKS.some((pack) => pack.id === id);
