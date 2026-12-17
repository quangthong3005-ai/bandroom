// Test data for performance work: a big library made by cloning the real songs with varied titles, keys, charts and lyrics.
//   node tools/gen-test-library.mjs [--songs 3000] [--setlists 30] [--seed 1]
// Writes into the content folder (public/content, or $BANDROOM_CONTENT) through tools/library.mjs, exactly like a publish.
// NEVER commit the result:  git checkout -- public/content && git clean -fdq public/content
import { readLibrary, writeLibrary, rebuild, LIB } from './library.mjs';
import { transposeChord, transposeKey } from '../public/js/theory.js';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const N = +arg('songs', 3000), NSL = +arg('setlists', 30);
let seed = +arg('seed', 1);
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = (a) => a[Math.floor(rnd() * a.length)];

const W1 = ['Mưa', 'Nắng', 'Đêm', 'Chiều', 'Phố', 'Biển', 'Gió', 'Tình', 'Mùa', 'Giấc', 'Midnight', 'Summer', 'Golden', 'Broken', 'Electric', 'Silent', 'Wild', 'Blue', 'Velvet', 'Neon'];
const W2 = ['Sài Gòn', 'Hà Nội', 'Đà Lạt', 'Thu', 'Xưa', 'Yêu Thương', 'Vội Vàng', 'Không Tên', 'Dreams', 'Heart', 'Highway', 'Lights', 'River', 'Rain', 'Fire', 'Love Song', 'Groove', 'Avenue', 'Sky', 'Memories'];
const ARTISTS = ['Mỹ Tâm', 'Hà Anh Tuấn', 'Đen Vâu', 'Sơn Tùng M-TP', 'Hoàng Dũng', 'Vũ.', 'Bùi Anh Tuấn', 'Ngọt', 'Chillies', 'Coldplay', 'Bruno Mars', 'Adele', 'Maroon 5', 'Eagles', 'Toto', 'Earth, Wind & Fire', 'Stevie Wonder', 'John Mayer', 'Norah Jones', 'Queen'];

const base = await readLibrary();
const src = base.songs.filter(s => !s.id.includes('-g'));
if (!src.length) throw new Error('library.json has no songs to clone');
const songs = [];
for (let n = 0; n < N; n++) {
  const o = src[n % src.length];
  const semis = Math.floor(rnd() * 12) - 5;
  const key = o.key ? transposeKey(o.key, semis) : '';
  const tr = (c) => (c && c !== 'L' ? transposeChord(c, semis, key || undefined) : c);
  const chart = o.chart ? JSON.parse(JSON.stringify(o.chart)) : undefined;
  if (chart) {
    for (const sec of chart.sections || []) for (const c of sec.chords || []) c.c = tr(c.c);
    for (const c of chart.pickupChords || []) c.c = tr(c.c);
    if (rnd() < 0.3 && chart.sections?.length) chart.sections.push(JSON.parse(JSON.stringify(pick(chart.sections))));
  }
  const title = n < src.length ? o.title : `${pick(W1)} ${pick(W2)} ${n}`;
  songs.push({
    ...JSON.parse(JSON.stringify(o)),
    id: n < src.length ? o.id : `${o.id.slice(0, 30)}-g${n}`,
    title, artist: n < src.length ? o.artist : pick(ARTISTS), key,
    bpm: o.bpm ? Math.max(50, Math.round(o.bpm + (rnd() * 20 - 10))) : 0,
    chart,
    lyrics: o.lyrics ? o.lyrics.split('\n').map(l => (rnd() < 0.15 ? l.split(' ').reverse().join(' ') : l)).join('\n') : (rnd() < 0.5 ? `[Verse]\nLời bài ${title} | dòng thứ hai\n[Chorus]\n${title} | la la la` : undefined),
    tracks: undefined, // backing/count originals live on the leader's Mac only
    updatedAt: new Date(Date.UTC(2026, 0, 1) + n * 6e4).toISOString(),
  });
}
const setlists = [];
for (let k = 0; k < NSL; k++) {
  const items = []; const len = 12 + Math.floor(rnd() * 14);
  for (let j = 0; j < len; j++) {
    items.push({ songId: pick(songs).id, key: '', note: rnd() < 0.15 ? 'nối liền bài sau' : '' });
    if (rnd() < 0.15) items.push({ type: 'break', label: 'Chuyển bài', bars: 4, click: true });
  }
  const d = new Date(Date.UTC(2026, 11, 1) + (k - 10) * 3 * 864e5);
  setlists.push({ id: `test-show-${k + 1}`, name: `Show test ${k + 1}`, date: d.toISOString().slice(0, 10), time: '20:00', venue: pick(['Hard Rock Cafe', 'Phòng trà Bến Thành', 'Event Q7', 'Wedding Riverside']), notes: '', items });
}
const { lib } = await rebuild({ ...base, songs, setlists });
await writeLibrary(lib);
console.log(`${LIB}: ${lib.songs.length} bài, ${lib.setlists.length} setlist`);
