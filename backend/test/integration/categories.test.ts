import { describe, expect, it } from 'vitest';
import { categoryFor, radioCategoryFor, tvCategoryFor, TV_CATEGORIES, RADIO_CATEGORIES } from '../../src/lib/categories.js';

const tv = (name: string, group?: string, extra: Record<string, string> = {}) =>
  tvCategoryFor({ name, attributes: { ...(group ? { 'group-title': group } : {}), ...extra }, directives: [] });

describe('fixed categories', () => {
  it('keeps the agreed order with the fallback last', () => {
    expect(TV_CATEGORIES[0]).toBe('Загальні');
    expect(TV_CATEGORIES.at(-1)).toBe('Інше');
    expect(RADIO_CATEGORIES[0]).toBe('Українська музика');
    expect(RADIO_CATEGORIES.at(-1)).toBe('Інше');
  });

  it('sorts TV channels by name first', () => {
    expect(tv('Суспільне Львів', 'Україна 🇺🇦')).toBe('Регіональні');
    expect(tv('Суспільне Спорт HD', 'Україна 🇺🇦')).toBe('Спорт');
    expect(tv('Еспресо TV HD')).toBe('Новини');
    expect(tv('Плюс Плюс HD')).toBe('Дитячі');
    expect(tv('Discovery Channel HD')).toBe('Пізнавальні');
    expect(tv('1+1 Україна')).toBe('Загальні');
    expect(tv('Kvartal TV HD')).toBe('Розважальні');
    expect(tv('CineMan Сваты HD')).toBe('Серіали');
    expect(tv('BCU Action HD')).toBe('Фільми');
    expect(tv('Мумія (2026)', 'Інше')).toBe('Фільми');
    expect(tv('imedi GEO')).toBe('Іноземні');
  });

  it('falls back to the source category, then to the country', () => {
    expect(tv('Some Channel', 'SPORT 🏆')).toBe('Спорт');
    expect(tv('Some Channel', 'KINO ZAL')).toBe('Фільми');
    expect(tv('Some Channel', "CHILDREN'S 🧙")).toBe('Дитячі');
    expect(tv('Some Channel', 'Кухня')).toBe('Стиль життя');
    expect(tv('Some Channel', '', { 'tvg-country': 'PL' })).toBe('Іноземні');
    expect(tv('Some Channel')).toBe('Інше');
  });

  it('keeps a category that is already one of ours', () => {
    expect(tv('Мумія (2026)', 'Дитячі')).toBe('Дитячі');
    expect(radioCategoryFor({ name: 'Kiss FM', attributes: { 'group-title': 'Рок' }, directives: [] })).toBe('Рок');
  });

  it('reads a foreign radio category as tags', () => {
    expect(radioCategoryFor({ name: 'X', attributes: { 'group-title': 'Jazz' }, directives: [] })).toBe('Джаз і блюз');
    expect(radioCategoryFor({ name: 'Radio Roks', attributes: { 'group-title': 'Радіо' }, directives: [] })).toBe('Рок');
    expect(categoryFor({ name: 'Хіт FM', attributes: {}, directives: [] }, 'RADIO')).toBe('Поп');
  });
});
