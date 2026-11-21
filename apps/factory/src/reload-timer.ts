import type { ConfigHolder } from './config-holder';
import type { Config } from './config';

export function startReloadTimer(
  holder: ConfigHolder,
  seconds: (config: Config) => number,
  tick: () => void,
): () => void {
  let interval = seconds(holder.current());
  let timer = setInterval(tick, interval * 1000);
  const unsubscribe = holder.onReplace((next) => {
    if (seconds(next) === interval) return;
    clearInterval(timer);
    interval = seconds(next);
    timer = setInterval(tick, interval * 1000);
  });
  return () => {
    clearInterval(timer);
    unsubscribe();
  };
}
