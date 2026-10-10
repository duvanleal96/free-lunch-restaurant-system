import type { RandomSource } from '../../domain/random.port.js';

export class MathRandomSource implements RandomSource {
  public next(): number {
    return Math.random();
  }
}

export const mathRandom: RandomSource = new MathRandomSource();
