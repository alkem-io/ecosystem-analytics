import { describe, it, expect } from 'vitest';
import { bubbleInitials } from '../../../shared/src/dashboard/components/layout-a/PhaseBubbles.js';

describe('small phase bubbles stay identifiable', () => {
  it('takes two letters from two words, or from the only word', () => {
    expect(bubbleInitials('Proactieve Dienstverlening (voorlopige werktitel)')).toBe('PD');
    expect(bubbleInitials('Waardescanner')).toBe('WA');
    expect(bubbleInitials("'t Heerlens Heitje")).toBe('TH');
    expect(bubbleInitials('X')).toBe('X');
  });
});
