// probe-endpoint <url>: exit 0 when the server gives any HTTP answer within 2 seconds, else 1.
fetch(process.argv[2], { signal: AbortSignal.timeout(2000) }).then(() => process.exit(0), () => process.exit(1));
