// The runner's timeout races only an async test, and only once the event loop
// turns: a synchronous test past its timeout passes (Node.js 18.12 to 24). A
// test held to its timeout does its work, then waits for a timer, which runs
// after the timeout's own whenever the work outlasted it: timers fire in the
// order they expire. The test reads no clock; the runner fails it.
const bounded = (work) => async () => {
  work();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

module.exports = { bounded };
