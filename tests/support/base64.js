// Runs a function while Uint8Array has no base64 of its own, which Node.js 26
// has and the versions before it lack, then puts back what was there: the browser twin's btoa
// and atob are what runs meanwhile. Descriptors, so a method comes back as
// the platform defined it.
const withoutNativeBase64 = (fn) => {
  const places = [
    [Uint8Array.prototype, 'toBase64'],
    [Uint8Array, 'fromBase64'],
  ];
  const own = places.map(([holder, key]) => Object.getOwnPropertyDescriptor(holder, key));
  for (const [holder, key] of places) delete holder[key];
  try {
    return fn();
  } finally {
    for (let i = 0; i < places.length; i++) {
      const [holder, key] = places[i];
      if (own[i] === undefined) delete holder[key];
      else Object.defineProperty(holder, key, own[i]);
    }
  }
};

module.exports = { withoutNativeBase64 };
