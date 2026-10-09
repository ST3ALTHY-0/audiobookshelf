/**
 * This plugin should never be loaded because its manifest is invalid
 */

async function init(context) {
  throw new Error('This should never be called - manifest is invalid')
}

module.exports = {
  init
}
