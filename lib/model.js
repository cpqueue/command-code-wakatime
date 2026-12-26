// WakaTime groups models by the text before the slash. Gemini and GPT are
// families, so report "gemini-4-helium" as "helium/4" and "gpt-6.3-astra" as
// "astra/6.3". Add new names here.
const NAMES = 'argon|carbon|helium|hydrogen|neon|astra|luna|sol|terra';
const NAMED = new RegExp(`(?:^|/)(?:gemini|gpt)[-/](\\d[\\d.]*)-(${NAMES})(-[\\w.-]+)?$`);
const UNVERSIONED = new RegExp(`(?:^|/)(?:gemini|gpt)[-/](${NAMES})(-[\\w.-]+)?$`);
const MUSE_NAMED = /(?:^|\/)muse[-/](ember|spark|wonder)(?:[-/](\d[\w.-]*))?$/;
const BRAND_TIER = /^(mistral|deepseek|qwen|glm|grok|longcat|nemotron|step)[-_]([a-z]+[-_]\d[\w.-]*)$/;

// Accepts ids such as "deepseek/deepseek-v4.1-flash", "moonshotai/Kimi-K3.1-Pro",
// "mistral/mistral-large-4", "recursive/flint-v1.1:free", "qwen3-coder", and
// labels such as "Claude Sonnet 5.5 (High)".
function modelToken(name, effort) {
  if (typeof name !== 'string' || name.length > 160) return '';
  const model = name
    .trim()
    .toLowerCase()
    .replace(/[()]/g, '')
    .replace(/\s+/g, '-')
    .replace(/:[a-z0-9._-]+$/, '');
  if (!/^[a-z0-9][a-z0-9._/-]*$/.test(model)) return '';

  const normalizedEffort = typeof effort === 'string' ? effort.trim().toLowerCase() : '';
  const effortSuffix =
    /^[a-z]+$/.test(normalizedEffort) && normalizedEffort !== 'none' && normalizedEffort !== 'off'
      ? `-${normalizedEffort}`
      : '';

  const withEffort = (token) => {
    if (!token) return '';
    if (!effortSuffix || token.endsWith(effortSuffix)) return token;
    return `${token}${effortSuffix}`;
  };

  const named = model.match(NAMED);
  if (named) return withEffort(`${named[2]}/${named[1]}${named[3] || ''}`);

  const unversioned = model.match(UNVERSIONED);
  if (unversioned) return withEffort(`${unversioned[1]}/latest${unversioned[2] || ''}`);

  const muse = model.match(MUSE_NAMED);
  if (muse) return withEffort(`${muse[1]}/${muse[2] || 'latest'}`);

  const base = model.split('/').pop();

  const letterPrefixed = base.match(/^([a-z][a-z.]*)[-_]([a-uw-z]\d[\w.-]*)$/);
  if (letterPrefixed) return withEffort(`${letterPrefixed[1]}/${letterPrefixed[2]}`);

  const brandTier = base.match(BRAND_TIER);
  if (brandTier) return withEffort(`${brandTier[1]}/${brandTier[2]}`);

  const plain = base.match(/^(?:[a-z][a-z.]*-)*?([a-z][a-z.]*)[-_]v?(\d[\w.-]*)$/);
  if (plain) return withEffort(`${plain[1]}/${plain[2]}`);

  const compact = base.match(/^([a-z]+)(\d[\w.-]*)$/);
  if (compact) return withEffort(`${compact[1]}/${compact[2]}`);

  return '';
}

module.exports = { modelToken };
