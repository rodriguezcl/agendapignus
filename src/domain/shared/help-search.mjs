const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

// Only build an index after the first search, scoped to the visible sections.
export function createHelpSearch(available, faqEntries) {
  let index
  return query => {
    const term = normalize(query).trim()
    if (!term) return []
    if (!index) {
      const moduleResults = available.flatMap(section => section.articles.map((article, index) => ({
        ...article, section, index
      })))
      const faqSection = { id: 'faq', icon: 'help', title: 'Preguntas frecuentes' }
      const faqResults = faqEntries.map(([title, body], index) => ({ title, body, section: faqSection, index }))
      index = [...moduleResults, ...faqResults].map(item => ({
        item,
        text: normalize(item.section === faqSection
          ? `${item.title} ${item.body}`
          : `${item.section.title} ${item.title} ${item.intro || ''} ${item.body || ''} ${(item.steps || []).join(' ')} ${item.note || ''}`)
      }))
    }
    const results = []
    for (const entry of index) if (entry.text.includes(term)) results.push(entry.item)
    return results
  }
}
