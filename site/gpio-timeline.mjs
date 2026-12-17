// Peripheral timers run in microseconds. Several deadlines can pass between
// trace batches, so deliver the transitions on the ESP32 clock, in order.
export function createGpioTimeline(hz) {
  const queue = [];
  let head = 0;
  let offset,
    active = false;

  function enqueue(edges, now, timersPending) {
    if (queue.length - head + edges.length > 32768)
      throw Error('Peripheral GPIO backlog exceeded.');
    for (const [pin, level, us] of edges) {
      const cycle = Math.round((us * hz) / 1e6);
      // A late batch can shift the waveform forward, but cannot squeeze it.
      offset = Math.max(offset ?? -Infinity, now - cycle);
      queue.push({ cycle: cycle + offset, pin, level });
    }
    active = timersPending;
  }

  function deliver(now, drive) {
    while (head < queue.length && queue[head].cycle <= now) {
      const { pin, level } = queue[head++];
      drive(pin, level);
    }
    if (head === queue.length) {
      // Independent interactions do not inherit latency from a previous burst.
      if (!active) offset = undefined;
      head = queue.length = 0;
    } else if (head >= 1024) {
      queue.splice(0, head);
      head = 0;
    }
  }

  function slice(now, budget) {
    return head === queue.length ? budget : Math.min(budget, queue[head].cycle - now);
  }
  return { enqueue, deliver, slice };
}
