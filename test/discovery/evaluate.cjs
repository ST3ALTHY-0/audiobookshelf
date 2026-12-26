// Each row is a source and two graded analogues in descending relevance.
// Fictional, hand-written descriptions. The remaining rows supply hard negatives.
const previous = require('./previous.cjs')
const current = require('../../examples/plugins/discovery/rank')
const rows =
  `Fantasy|Crownfall|dragon rebellion disputed throne|Dragon Regency|regency rebels contest the throne with dragon riders|Burning Court|court conspiracy and disputed succession
Fantasy|Ash Knife|assassin palace poison betrayal|Silent Chalice|palace assassin hunts a poison merchant|Rose Spy|royal spy confronts betrayal
Fantasy|Stone Steps|cultivation academy martial tournament|Jade Rank|martial rivals advance through cultivation ranks|Rising Fist|academy tournament tests young fighters
Fantasy|Dungeon Clock|dungeon raid guild levels|Guild Reset|guild trapped in dungeon time loop|Last Level|raid boss guards hidden levels
Fantasy|Metro Hex|witch detective subway ghosts|Ghost Line|subway ghosts haunt an urban witch|Street Oracle|detective follows magical subway trail
Science Fiction|Sunless|colony oxygen survival mars|Red Habitat|oxygen crisis threatens mars colony|Last Dome|survival under a broken habitat dome
Science Fiction|Black Fleet|fleet mutiny starship blockade|Rebel Helm|starship crew plots mutiny during blockade|The Siege|fleet defends remote planets
Science Fiction|Cipher City|corporate surveillance memory implants|Memory Tax|corporate agents erase memory implants|Glass Citizen|surveillance state controls a city
Mystery|Locked Tide|island murder impossible alibi|Tide Table|island detective breaks impossible alibi|Cliff House|murder during isolated coastal reunion
Mystery|Tea House|village bakery amateur sleuth|Crumb Trail|amateur sleuth investigates bakery theft|Market Bell|village secrets uncovered by a baker
Thriller|Border Signal|double agent embassy defection|Silent Visa|embassy double agent plans escape|Across Winter|defection across guarded border
Thriller|Patient Zero|hospital conspiracy clinical trials|Trial Night|hospital records expose clinical fraud|The Ward|doctor uncovers medical conspiracy
Romance|Summer Letters|second chance coastal reunion|Return Address|coastal lovers get second chance|The Pier|reunion reignites summer affection
Romance|Office Fire|rivals workplace fake dating|Borrowed Ring|workplace rivals agree to fake engagement|Stage Kiss|dating becomes real during performance
Historical Fiction|Ink Road|medieval manuscript monastery forgery|False Gospel|monastery conceals medieval forgery|The Scribe|manuscript stolen during siege
Historical Fiction|Winter Rail|wartime resistance occupied railway|Last Ticket|resistance sabotages occupied railway|Hidden Station|wartime refugees flee by train
Nonfiction|Salt Roads|trade maritime empire economics|Ocean Ledger|maritime trade shaped empire taxation|Port Cities|economics of shipping networks
Nonfiction|Quiet Brain|sleep neuroscience memory research|Night Lab|neuroscience experiments on sleep and memory|Recall|research into learning and memory
Nonfiction|Lost Ice|polar expedition endurance rescue|Frozen Map|polar rescue expedition faces storms|White Miles|endurance through arctic winter
Fantasy|Wolf Pact|found family mercenary outcasts|Stray Banner|mercenary outcasts build found family|Broken Shield|soldiers seek family after exile
Mystery|Buried Sound|podcast cold case missing sister|Static Files|podcast revisits cold case disappearance|Vanished|missing relative sparks investigation
Science Fiction|The Garden|alien ecology first contact|Forest Tongue|alien contact through forest ecology|Signal Root|scientists decode alien signals
Thriller|Glass Vault|heist museum stolen painting|Frame Job|museum heist targets rare painting|Canvas Trail|stolen artwork crosses borders
Fantasy|Clock Chapel|clockwork magic cathedral rebellion|Brass Choir|clockwork priests defend cathedral magic|Copper Uprising|rebellion against mechanical rulers`
    .split('\n')
    .map((x) => x.split('|'))
const catalog = rows.flatMap(([genre, title, description, a, x, b, y], i) =>
  [
    [title, description],
    [a, x],
    [b, y]
  ].map(([title, description], j) => ({
    title,
    description: i % 7 === 0 && j === 1 ? '' : description,
    tags: i % 7 === 0 && j === 1 ? [description.split(' ').slice(0, 2).join(' ')] : [],
    authors: [{ name: 'writer ' + ((i + j) % 16) }],
    genres: [j === 1 && i % 2 === 0 ? 'Adventure' : genre],
    i,
    j,
    pop: (i * 17 + j * 5) % 29
  }))
)
for (const strategy of ['random', 'genre', 'popularity', 'previous', 'current']) {
  const engine = strategy === 'previous' ? previous : current
  const seen = new Set()
  const sums = { precision3: 0, recall3: 0, ndcg3: 0, mrr: 0, authors: 0 }
  for (const seed of catalog.filter((b) => !b.j)) {
    const f = engine.features(seed)
    const ranked = catalog
      .filter((b) => b !== seed)
      .map((b, k) => ({
        b,
        grade: b.i === seed.i ? 3 - b.j : 0,
        value:
          strategy === 'random'
            ? Math.sin(k * 713 + seed.i * 919)
            : strategy === 'genre'
            ? Number(b.genres[0] === seed.genres[0])
            : strategy === 'popularity'
            ? b.pop
            : engine.similarity(f, engine.features(b)).score
      }))
      .sort((a, b) => b.value - a.value)
    const top = ranked.slice(0, 3)
    const n = top.filter((x) => x.grade).length
    sums.precision3 += n / 3
    sums.recall3 += n / 2
    sums.ndcg3 += top.reduce((a, x, j) => a + x.grade / Math.log2(j + 2), 0) / (2 + 1 / Math.log2(3))
    sums.mrr += 1 / (1 + ranked.findIndex((x) => x.grade))
    sums.authors += new Set(top.map((x) => x.b.authors[0].name)).size
    top.forEach((x) => seen.add(x.b.title))
    if (strategy === 'current' && seed.i < 4)
      console.log(
        seed.title,
        top.map((x) => x.b.title)
      )
  }
  console.log(strategy, ...Object.entries(sums).map(([k, v]) => k + '=' + (v / rows.length).toFixed(3)), 'coverage=' + (seen.size / catalog.length).toFixed(3))
}
