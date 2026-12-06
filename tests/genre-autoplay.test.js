import test from 'node:test';
import assert from 'node:assert/strict';
import { randomGenres, randomGenre } from '../src/music/genres.js';
import { genreMenuRows } from '../src/music/genre-menu.js';

test('Autoplay is a valid random genre without fixed searches', () => {
  assert.equal(randomGenre('autoplay').value, 'autoplay');
  assert.equal(randomGenre('autoplay').searches, undefined);
});
test('Genre select menu stays within Discord 25-option limit and offers Autoplay as a button', () => {
  const rows = genreMenuRows('u', 'm', { enabled: true }).map((row) => row.toJSON());
  const select = rows[0].components[0];
  assert.ok(select.options.length <= 25);
  assert.ok(!select.options.some((option) => option.value === 'autoplay'));
  assert.ok(rows[1].components.some((button) => button.custom_id === 'music:genre:u:m:autoplay'));
  assert.ok(randomGenres.length > select.options.length);
});
