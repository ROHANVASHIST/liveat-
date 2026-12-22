import { describe, it, expect } from 'vitest';
import { getDMRoomId } from '../chat';

describe('getDMRoomId', () => {
  it('is stable regardless of argument order', () => {
    expect(getDMRoomId('user-a', 'user-b')).toBe(getDMRoomId('user-b', 'user-a'));
  });

  it('uses the sorted ids with a dm prefix', () => {
    expect(getDMRoomId('user-b', 'user-a')).toBe('dm_user-a_user-b');
  });
});
