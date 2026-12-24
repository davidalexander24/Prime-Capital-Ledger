const counters = new Map<string, { count: number; expiresAt: number }>();
let down = false;

const live = (key: string) => {
  const counter = counters.get(key);
  return counter && counter.expiresAt > Date.now() ? counter : undefined;
};

// The two commands the limits use, answered from memory. Time comes from
// Date.now(), so a test can move the clock instead of waiting.
export const redis = {
  pipeline() {
    const commands: (() => number)[] = [];
    return {
      incr(key: string) {
        commands.push(() => {
          const counter = live(key) ?? { count: 0, expiresAt: Infinity };
          counter.count += 1;
          counters.set(key, counter);
          return counter.count;
        });
      },
      expire(key: string, seconds: number, option: "NX") {
        commands.push(() => {
          const counter = live(key);
          if (!counter || (option === "NX" && counter.expiresAt !== Infinity)) return 0;
          counter.expiresAt = Date.now() + seconds * 1000;
          return 1;
        });
      },
      async exec() {
        // A dead Redis does not refuse, it leaves the caller waiting.
        if (down) await new Promise(() => {});
        return commands.map((run) => run());
      },
    };
  },
};

export function resetRedis() {
  counters.clear();
  down = false;
}

export function stopRedis() {
  down = true;
}
