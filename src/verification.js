const months = [
  'jan', 'feb', 'mar', 'apr', 'may', 'jun',
  'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
];

export function normalizeName(value) {
  return value.normalize('NFKD')
    .replace(/\p{Mark}/gu, '')
    .toLowerCase()
    .replace(/[’']/gu, '')
    .replace(/[^\p{Letter}]+/gu, ' ')
    .trim();
}

function canonicalDate(year, month, day) {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return '';
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return '';
  return date.toISOString().slice(0, 10);
}

export function normalizeDate(value, order = 'auto') {
  const iso = value.match(/\b(\d{4})\s*[-/. ]\s*(\d{1,2})\s*[-/. ]\s*(\d{1,2})\b/);
  if (iso) return canonicalDate(+iso[1], +iso[2], +iso[3]);

  const numeric = value.match(/\b(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4})\b/);
  if (numeric) {
    const [, first, second, year] = numeric.map(Number);
    if (order === 'mdy') return canonicalDate(year, first, second);
    if (order === 'dmy') return canonicalDate(year, second, first);
    if (first <= 12 && second <= 12 && first !== second) return '';
    return canonicalDate(year, first > 12 ? second : first, first > 12 ? first : second);
  }

  const dayFirst = value.match(/\b(\d{1,2})\s+([a-z]{3,9})[ ,]+(\d{4})\b/i);
  if (dayFirst) return canonicalDate(+dayFirst[3], months.indexOf(dayFirst[2].slice(0, 3).toLowerCase()) + 1, +dayFirst[1]);

  const monthFirst = value.match(/\b([a-z]{3,9})\s+(\d{1,2})[ ,]+(\d{4})\b/i);
  if (monthFirst) return canonicalDate(+monthFirst[3], months.indexOf(monthFirst[1].slice(0, 3).toLowerCase()) + 1, +monthFirst[2]);

  return '';
}

const nameLabel = /^(?:full name|name)\b/i;
const birthLabel = /^(?:3[\s.:|]*\s*)?(?:date of birth|birth date|d\.?\s*o\.?\s*b)\b\.?/i;
const numberLabel = /^1\s*[,./]\s*2\b/;
const dateValue = /\b(?:\d{4}\s*[-/. ]\s*\d{1,2}\s*[-/. ]\s*\d{1,2}|\d{1,2}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{4}|\d{1,2}\s+[a-z]{3,9}[ ,]+\d{4}|[a-z]{3,9}\s+\d{1,2}[ ,]+\d{4})\b/gi;

const isName = (value) => /^[\p{Letter}\p{Mark} .’'\-]{1,100}$/u.test(value)
  && /[\p{Letter}]/u.test(value)
  && !/^(date of birth|birth date|dob|surname|last name|first name|given names?|fictional record|sample id|proofbench)$/i.test(value);

const linesOf = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
const valueAfter = (line, match) => line.slice(match[0].length).replace(/^[\s:|\-]+/, '').trim();

function valuesFor(lines, label) {
  return lines.flatMap((line, index) => {
    const match = line.match(label);
    return match ? valueAfter(line, match) || lines[index + 1] || [] : [];
  });
}

function readName(lines) {
  const labeled = valuesFor(lines, nameLabel).find(isName);
  if (labeled) return labeled;
  const given = valuesFor(lines, /^(?:first name|given names?)\b/i).find(isName);
  const family = valuesFor(lines, /^(?:last name|surname|family name)\b/i).find(isName);
  if (given && family) return given + ' ' + family;

  for (const [index, line] of lines.entries()) {
    const label = line.match(numberLabel);
    if (!label) continue;
    const inline = valueAfter(line, label);
    const [first, last] = inline ? [inline, lines[index + 1]] : lines.slice(index + 1, index + 3);
    if (first && last && isName(first) && isName(last)) return first + ' ' + last;
  }
  return '';
}

function readMarkedName(text) {
  const lines = linesOf(text);
  if (lines.length > 2) return '';
  const value = lines.join(' ').replace(/^(?:full name\b|1\s*[,./]?\s*2(?=\s))[\s:|\-]*/i, '');
  return isName(value) ? value : '';
}

function readBirth(values, order) {
  const dates = new Map();
  for (const value of values) {
    const [candidate, ...extra] = value.match(dateValue) || [];
    const date = candidate === value && !extra.length ? normalizeDate(value, order) : '';
    if (!date) return { text: '', date: '' };
    dates.set(date, value);
  }
  if (dates.size !== 1) return { text: '', date: '' };
  const [[date, text]] = dates;
  return { text, date };
}

export function readDocument(text, details, marked = {}) {
  const lines = linesOf(text);
  const name = marked.name === undefined ? readName(lines) : readMarkedName(marked.name);
  const birth = marked.birth === undefined
    ? readBirth(valuesFor(lines, birthLabel), marked.dateOrder || 'auto')
    : readBirth([marked.birth.trim().replace(birthLabel, '').replace(/^[\s:|]+/, '').trim()], marked.dateOrder);

  return [
    {
      label: 'Full name',
      entered: details.name,
      extracted: name,
      state: name ? (normalizeName(name) === normalizeName(details.name) ? 'match' : 'different') : 'unreadable',
    },
    {
      label: 'Date of birth',
      entered: details.birth,
      extracted: birth.text,
      state: birth.date ? (birth.date === details.birth ? 'match' : 'different') : 'unreadable',
    },
  ];
}
