const { features, clean } = require('./rank')
// Only apply filters that can be checked with local evidence.
module.exports = function query(value) {
  const text = clean(typeof value === 'string' ? value.slice(0, 240) : '')
  if (!text) return null
  const terms = text
    .replace(/\b(books?|series|long|with|that|similar|like|completed|finished|unread|listened|have|from|only|about|less|without|romance free)\b/g, ' ')
    .trim()
  const f = features({ description: terms, authors: [] })
  for (const token of terms.split(/ +/)) if (token.length > 2) f.set('g:' + token, 1)
  if (terms) f.set('g:' + terms, 2)
  return {
    id: 'query',
    reference: text.match(/^(?:books? |series )?(?:like|similar to) (.+?)(?: but | with less | without |$)/)?.[1],
    f,
    series: /\bseries\b/.test(text),
    long: /\blong\b/.test(text),
    completed: /\b(completed|finished)\b/.test(text),
    unread: /unread|not listened/.test(text),
    less: /less romance|without romance/.test(text)
  }
}
