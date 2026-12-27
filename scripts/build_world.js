/* 离线重建 world.js（教学示意）。
 *
 * 中国（含台湾省、香港、澳门、海南及南海诸岛）边界取自本地官方标准行政区划
 * GeoJSON（tools/china_official.json）；世界其他国家/地区轮廓沿用现有
 * world.js 中的 Natural Earth 50m 基线。运行时只读本地 world.js，不请求外部地图。
 *
 * 用法： node scripts/build_world.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WORLD = path.join(ROOT, 'static', 'js', 'world.js');
const CHINA = path.join(ROOT, 'tools', 'china_official.json');

const SKIP = new Set(['中国', '中国台湾']);

function decimate(ring, minStep, digits) {
  const out = [];
  for (const [lon, lat] of ring) {
    const pair = [round(lat, digits), round(lon, digits)];
    if (out.length && out[out.length - 1].join() === pair.join()) continue;
    if (out.length) {
      const [py, px] = out[out.length - 1];
      const d = Math.hypot((pair[0] - py) * Math.cos((Math.PI * pair[0]) / 180), pair[1] - px);
      if (d < minStep) continue;
    }
    out.push(pair);
  }
  if (ring.length && out.length) {
    const last = [round(ring[ring.length - 1][1], digits), round(ring[ring.length - 1][0], digits)];
    if (out[out.length - 1].join() !== last.join()) out.push(last);
  }
  if (out.length >= 4 && out[0].join() !== out[out.length - 1].join()) out.push(out[0]);
  return out.length >= 4 ? out : null;
}

function round(v, d) { return Number(v.toFixed(d)); }

function chinaRings(geo) {
  const rings = [];
  const minStep = 0.03;
  for (const f of geo.features) {
    const geom = f.geometry || {};
    const polys = geom.type === 'Polygon' ? [geom.coordinates]
      : geom.type === 'MultiPolygon' ? geom.coordinates : [];
    for (const poly of polys) {
      if (!poly || !poly[0]) continue;
      const r = decimate(poly[0], minStep, 3);
      if (r) rings.push(r);
    }
  }
  return rings;
}

// 读取现有 world.js 基线
const raw = fs.readFileSync(WORLD, 'utf8');
const m = raw.match(/window\.WORLD_COUNTRIES\s*=\s*(\[[\s\S]*\]);/);
if (!m) throw new Error('无法解析现有 world.js');
const baseline = JSON.parse(m[1]);
const others = baseline.filter(c => !SKIP.has(c.name));

// 合并官方标准中国边界
const geo = JSON.parse(fs.readFileSync(CHINA, 'utf8'));
const china = { name: '中国', rings: chinaRings(geo) };

const countries = [china, ...others];
const payload = JSON.stringify(countries, ensureAscii());
const header = [
  '/* 世界轮廓离线烘焙（课堂教学示意）。',
  ' * 中国（含台湾省、香港、澳门、海南及南海诸岛）边界依据官方标准行政区划数据；',
  ' * 其他国家/地区轮廓为 Natural Earth 50m 教学示意，非现行国界 / 测绘依据。',
  ' * 历史朝代疆域仅为课堂示意，领土主权以官方标准地图为准。 */'
].join('\n');

fs.writeFileSync(WORLD, `${header}\nwindow.WORLD_COUNTRIES = ${payload};\n`, 'utf8');

const pts = countries.reduce((s, c) => s + c.rings.reduce((a, r) => a + r.length, 0), 0);
console.log(`countries=${countries.length} rings=${countries.reduce((s, c) => s + c.rings.length, 0)} points=${pts} bytes=${fs.statSync(WORLD).size}`);

function ensureAscii() { return { replacer: undefined }; }
