const { AssertionError } = require('node:assert/strict');

const DEFAULT_SEED = 0x54504150;
const CJK_CHARS = '微积分线性代数概率统计物理化学英语程序算法数据结构操作系统计算网络模拟真题测试综合期末中卷';
const ASCII_LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createRng(seed) {
  const next = mulberry32(seed);
  const int = (min, max) => Math.floor(next() * (max - min + 1)) + min;
  const bool = (prob = 0.5) => next() < prob;
  const pick = (arr) => {
    if (!arr.length) throw new Error('Cannot pick from an empty array');
    return arr[int(0, arr.length - 1)];
  };
  const shuffle = (arr) => {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = int(0, i);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  const subset = (arr, minLen = 0, maxLen = arr.length) => {
    const lo = Math.max(0, Math.min(minLen, arr.length));
    const hi = Math.max(lo, Math.min(maxLen, arr.length));
    return shuffle(arr).slice(0, int(lo, hi));
  };
  const array = (fn, minLen = 0, maxLen = 8) => {
    const len = int(minLen, maxLen);
    return Array.from({ length: len }, (_, i) => fn(i));
  };
  const string = (alphabet, minLen = 0, maxLen = 12) => {
    const len = int(minLen, maxLen);
    let out = '';
    for (let i = 0; i < len; i++) out += alphabet[int(0, alphabet.length - 1)];
    return out;
  };
  const asciiWord = (minLen = 2, maxLen = 10) => string(ASCII_LETTERS, minLen, maxLen);
  const cjkText = (minLen = 1, maxLen = 12) => string(CJK_CHARS, minLen, maxLen);
  return { next, int, bool, pick, shuffle, subset, array, string, asciiWord, cjkText };
}

function* shrinkValue(val, customShrink) {
  if (typeof customShrink === 'function') {
    yield* customShrink(val);
    return;
  }
  if (typeof val === 'string') {
    if (val.length === 0) return;
    yield '';
    if (val.length > 1) {
      const mid = Math.floor(val.length / 2);
      yield val.slice(0, mid);
      yield val.slice(mid);
      yield val.slice(1);
      yield val.slice(0, -1);
      for (let i = 0; i < val.length && i < 12; i++) {
        yield val.slice(0, i) + val.slice(i + 1);
      }
    }
    return;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return;
    yield [];
    if (val.length > 1) {
      const mid = Math.floor(val.length / 2);
      yield val.slice(0, mid);
      yield val.slice(mid);
      for (let i = 0; i < val.length && i < 10; i++) {
        yield [...val.slice(0, i), ...val.slice(i + 1)];
      }
    }
    for (let i = 0; i < val.length && i < 6; i++) {
      for (const smaller of shrinkValue(val[i])) {
        const copy = val.slice();
        copy[i] = smaller;
        yield copy;
      }
    }
    return;
  }
  if (val && typeof val === 'object' && Object.getPrototypeOf(val) === Object.prototype) {
    const keys = Object.keys(val);
    for (const key of keys.slice(0, 8)) {
      for (const smaller of shrinkValue(val[key])) {
        yield { ...val, [key]: smaller };
      }
    }
  }
}

function canAutoShrink(val, opts) {
  if (opts.shrink === false) return false;
  if (typeof opts.shrink === 'function' || opts.shrink === true) return true;
  return typeof val === 'string' || Array.isArray(val);
}

function formatCounterexample(value) {
  let json;
  try {
    json = JSON.stringify(value, (_k, v) => (typeof v === 'string' && v.length > 300 ? v.slice(0, 300) + `…(${v.length})` : v));
  } catch {
    json = String(value);
  }
  return json && json.length > 900 ? json.slice(0, 900) + '…' : json;
}

function resolveArgs(options, generator, predicate) {
  if (typeof options === 'function') return { opts: {}, gen: options, pred: generator };
  return { opts: options || {}, gen: generator, pred: predicate };
}

function resolveSeed(name, opts) {
  const baseSeed = opts.seed !== undefined ? Number(opts.seed) : Number(process.env.PBT_SEED ?? DEFAULT_SEED);
  const subSeed = ((baseSeed >>> 0) ^ fnv1a(name)) >>> 0;
  return { baseSeed: baseSeed >>> 0, subSeed };
}

function reportFailure(name, baseSeed, index, original, shrunk, err) {
  const detail = err instanceof Error ? err.message : String(err);
  const origStr = formatCounterexample(original);
  const shrunkStr = formatCounterexample(shrunk);
  const counterexample = shrunkStr !== origStr
    ? `Original: ${origStr}\nShrunk: ${shrunkStr}`
    : `Original: ${origStr}`;
  const failure = new AssertionError({
    message: `Property "${name}" failed (PBT_SEED=${baseSeed}, case=${index})\n${counterexample}\nError: ${detail}`,
  });
  if (err instanceof Error && err.stack) failure.stack = `${failure.message}\n${err.stack}`;
  throw failure;
}

function forAll(name, options, generator, predicate) {
  const { opts, gen, pred } = resolveArgs(options, generator, predicate);
  const { runs = 150, seeds = [] } = opts;
  const { baseSeed, subSeed } = resolveSeed(name, opts);
  const rng = createRng(subSeed);

  for (let i = 0; i < seeds.length + runs; i++) {
    const input = i < seeds.length ? seeds[i] : gen(rng, i - seeds.length);
    try {
      pred(input, i);
    } catch (err) {
      let shrunk = input;
      let lastErr = err;
      if (canAutoShrink(input, opts)) {
        const custom = typeof opts.shrink === 'function' ? opts.shrink : undefined;
        let steps = 0;
        let improved = true;
        while (improved && steps < 60) {
          improved = false;
          for (const candidate of shrinkValue(shrunk, custom)) {
            if (steps >= 60) break;
            steps++;
            try {
              pred(candidate, i);
            } catch (candidateErr) {
              shrunk = candidate;
              lastErr = candidateErr;
              improved = true;
              break;
            }
          }
        }
      }
      reportFailure(name, baseSeed, i, input, shrunk, lastErr);
    }
  }
}

async function forAllAsync(name, options, generator, predicate) {
  const { opts, gen, pred } = resolveArgs(options, generator, predicate);
  const { runs = 150, seeds = [] } = opts;
  const { baseSeed, subSeed } = resolveSeed(name, opts);
  const rng = createRng(subSeed);

  for (let i = 0; i < seeds.length + runs; i++) {
    const input = i < seeds.length ? seeds[i] : gen(rng, i - seeds.length);
    try {
      await pred(input, i);
    } catch (err) {
      let shrunk = input;
      let lastErr = err;
      if (canAutoShrink(input, opts)) {
        const custom = typeof opts.shrink === 'function' ? opts.shrink : undefined;
        let steps = 0;
        let improved = true;
        while (improved && steps < 60) {
          improved = false;
          for (const candidate of shrinkValue(shrunk, custom)) {
            if (steps >= 60) break;
            steps++;
            try {
              await pred(candidate, i);
            } catch (candidateErr) {
              shrunk = candidate;
              lastErr = candidateErr;
              improved = true;
              break;
            }
          }
        }
      }
      reportFailure(name, baseSeed, i, input, shrunk, lastErr);
    }
  }
}

module.exports = { createRng, forAll, forAllAsync, mulberry32, shrinkValue };
