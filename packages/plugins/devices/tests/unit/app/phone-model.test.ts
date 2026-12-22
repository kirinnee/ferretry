import { describe, expect, it } from 'bun:test';
import { PHONE_KINDS, type PhoneKind, keyAbility } from '@ferretry/plugin-remotes/contract';
import {
  controlsFor,
  fittedRect,
  keyInput,
  phonePoint,
  refusalSentence,
  touchInput,
} from '../../../app/lib/phone-model.ts';
import { TouchSlots } from '../../../app/lib/touch-slots.ts';

describe('the controls row', () => {
  it('is what each kind of phone has, each button greyed with a reason exactly when its driver cannot press it', () => {
    expect(controlsFor('android').map(control => control.label)).toEqual(['Back', 'Home', 'Recents', 'Rotate']);
    expect(controlsFor('ios').map(control => control.key)).toEqual(['home', 'side', 'rotate', 'shake']);
    expect(controlsFor('ipados').map(control => control.key)).toEqual(['home', 'side', 'rotate', 'shake']);
    expect(controlsFor('watchos').map(control => control.key)).toEqual(['crown', 'side']);
    const greyed = (kind: PhoneKind) =>
      controlsFor(kind)
        .filter(control => control.reason !== undefined)
        .map(control => control.key);
    expect(greyed('android')).toEqual(['rotate']);
    expect(greyed('ios')).toEqual(['rotate', 'shake']);
    expect(greyed('watchos')).toEqual(['crown', 'side']);
    for (const kind of PHONE_KINDS)
      for (const control of controlsFor(kind)) {
        expect(control.reason === undefined).toBe(keyAbility(kind, control.key).can);
        if (control.reason !== undefined) expect(control.reason).toMatch(/^[A-Z].*[.]$/);
      }
  });
});

describe('where a pointer is on the phone', () => {
  const box = { left: 100, top: 50, width: 200, height: 400 };
  const screen = { width: 400, height: 800 };
  it('scales the point to the phone’s own pixels', () => {
    expect(phonePoint({ clientX: 200, clientY: 250 }, box, screen)).toEqual({ x: 200, y: 400 });
  });
  it('keeps the far edge inside the screen', () => {
    expect(phonePoint({ clientX: 300, clientY: 450 }, box, screen)).toEqual({ x: 399, y: 799 });
  });
  it('says nothing for a point outside the picture or a picture with no size', () => {
    expect(phonePoint({ clientX: 99, clientY: 100 }, box, screen)).toBeUndefined();
    expect(phonePoint({ clientX: 150, clientY: 451 }, box, screen)).toBeUndefined();
    expect(phonePoint({ clientX: 1, clientY: 1 }, { ...box, width: 0 }, screen)).toBeUndefined();
  });
});

describe('the part of the frame the picture covers', () => {
  const frame = { left: 0, top: 0, width: 390, height: 700 };
  it('is the whole frame when the shapes match, and bars above and below for a wider picture', () => {
    expect(fittedRect({ left: 10, top: 20, width: 200, height: 400 }, { width: 100, height: 200 })).toEqual({
      left: 10,
      top: 20,
      width: 200,
      height: 400,
    });
    expect(fittedRect(frame, { width: 720, height: 360 })).toEqual({ left: 0, top: 252.5, width: 390, height: 195 });
  });
  it('maps a point on a landscape picture in a tall frame, and ignores the bars', () => {
    const landscape = { width: 720, height: 360 };
    expect(phonePoint({ clientX: 97.5, clientY: 301.25 }, frame, landscape)).toEqual({ x: 180, y: 90 });
    expect(phonePoint({ clientX: 195, clientY: 100 }, frame, landscape)).toBeUndefined();
    expect(phonePoint({ clientX: 195, clientY: 600 }, frame, landscape)).toBeUndefined();
  });
  it('covers nothing for a picture with no size', () => {
    expect(fittedRect(frame, { width: 0, height: 0 }).width).toBe(0);
  });
});

describe('what is sent up the stream', () => {
  it('clamps a touch to what the contract takes', () => {
    expect(touchInput('down', 12, { x: -5, y: 99999 })).toEqual({
      t: 'touch',
      action: 'down',
      pointer: 9,
      x: 0,
      y: 8192,
    });
    expect(touchInput('up', -1, { x: 3, y: 4 })).toMatchObject({ pointer: 0 });
  });
  it('turns a typed character, Enter and Backspace into input, and nothing else', () => {
    const plain = { ctrlKey: false, metaKey: false, altKey: false };
    expect(keyInput({ ...plain, key: 'a' })).toEqual({ t: 'text', text: 'a' });
    expect(keyInput({ ...plain, key: 'Enter' })).toEqual({ t: 'key', key: 'enter' });
    expect(keyInput({ ...plain, key: 'Backspace' })).toEqual({ t: 'key', key: 'backspace' });
    expect(keyInput({ ...plain, key: 'ArrowUp' })).toBeUndefined();
    expect(keyInput({ ...plain, key: 'c', ctrlKey: true })).toBeUndefined();
  });
});

describe('what a refusal says', () => {
  it('names the grant and the unlock for a 401 or 403', () => {
    expect(refusalSentence({ status: 403 })).toContain('"device" grant');
    expect(refusalSentence({ status: 401 })).toContain('passkey');
  });
  it('gives any other failure its own words, or a plain stand-in', () => {
    expect(refusalSentence(new Error('The worker disconnected.'))).toBe('The worker disconnected.');
    expect(refusalSentence(new Error(''))).toBe('The phone did not answer.');
    expect(refusalSentence('nope')).toBe('The phone did not answer.');
  });
});

describe('fingers', () => {
  it('numbers pointers from 0 and gives a number back when a finger lifts', () => {
    const slots = new TouchSlots();
    expect(slots.down(40)).toBe(0);
    expect(slots.down(41)).toBe(1);
    expect(slots.down(40)).toBe(0);
    expect(slots.of(41)).toBe(1);
    expect(slots.up(40)).toBe(0);
    expect(slots.of(40)).toBeUndefined();
    expect(slots.down(42)).toBe(0);
    expect(slots.up(99)).toBeUndefined();
  });
  it('has ten fingers and no more', () => {
    const slots = new TouchSlots();
    for (let id = 0; id < 10; id += 1) slots.down(id);
    expect(slots.down(10)).toBeUndefined();
  });
});
