// Only run in a disposable child process with a parent-enforced timeout.
module.exports.init = () => { while (true) { /* Deliberately blocks Node.js. */ } }
