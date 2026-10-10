// Validates JSON structure and semantic URL, identity, version and permission rules.
const fs = require('fs')
const { validate } = require('../server/plugins/RegistrySchema')
const file = process.argv[2] || require('path').join(__dirname, 'registry.json')
try {
  const data = fs.readFileSync(file)
  if (data.length > 512 * 1024) throw new Error('Registry exceeds 512 KiB')
  validate(JSON.parse(data.toString('utf8')))
  console.log('Registry validation passed')
} catch (error) { console.error(error.message); process.exitCode = 1 }
