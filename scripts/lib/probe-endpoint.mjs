// probe-endpoint <url> [seconds]: exit 0 when the server gives any HTTP answer, else 1. One try of 2 seconds;
// with seconds, a new try every second until that time is over (a server that starts on its first connection).
const [url, seconds] = process.argv.slice(2);
const until = Date.now() + (Number(seconds) || 0) * 1000;
for (;;) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    process.exit(0);
  } catch {
    if (Date.now() >= until) process.exit(1);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
