// React Native does not provide Node's Buffer globally. Install compatibility globals
// before Expo Router evaluates any screen or native OCR module.
const { Buffer } = require("buffer");
globalThis.Buffer = globalThis.Buffer || Buffer;

if (typeof globalThis.TextDecoder === "undefined" || typeof globalThis.TextEncoder === "undefined") {
  const { TextDecoder, TextEncoder } = require("text-encoding");
  globalThis.TextDecoder = globalThis.TextDecoder || TextDecoder;
  globalThis.TextEncoder = globalThis.TextEncoder || TextEncoder;
}

require("expo-router/entry");
