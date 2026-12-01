import { describe, it, expect } from 'vitest';
import { DugoutLabDB, createTryout, addCandidate, updateCandidate, setScore, scoreId, deleteTryout, updateTryout, getSettings, saveSettings } from '../src/db/db';
import { kidMarks, reportScope, wearingOn, parseCandidateList, buildBoard, sortBoard, currentSession, myProgress, coachCounts, renderBoardHtml, sortCandidates, fmt, DEFAULT_STATIONS, visibleStations } from '../src/engine/tryout';
import { LEAN_STATION, NOTE_STATION, nowIso, type Candidate, type Tryout, type TryoutScore } from '../src/engine/types';
import { buildTryoutPdf, pdfSafe, tryoutPdfName } from '../src/io/tryoutPdf';

/** A PDF's bytes as text, one character per byte, so a test can look for words in it. */
const latin1 = (b: Uint8Array) => { let out = ''; for (let i = 0; i < b.length; i += 8192) out += String.fromCharCode(...b.subarray(i, i + 8192)); return out; };

let n = 0;
const fresh = () => new DugoutLabDB('tryout-' + Date.now() + '-' + n++);
const ts = nowIso();
const tryout = (): Tryout => ({ id: 't', name: 'Warriors tryouts', stations: [{ id: 'gb', label: 'Ground balls' }, { id: 'hit', label: 'Hitting' }, { id: 'pit', label: 'Pitching' }, { id: 'old', label: 'Retired', hidden: true }], sessions: [{ id: 's1', label: 'Night 1', date: '2026-11-23' }, { id: 's2', label: 'Night 2', date: '2026-11-30' }], createdAt: ts, updatedAt: ts });
const kid = (id: string, name: string, over: Partial<Candidate> = {}): Candidate => ({ id, tryoutId: 't', name, createdAt: ts, updatedAt: ts, ...over });
let seq = 0;
const mark = (candidateId: string, stationId: string, by: string, value: number | undefined, over: Partial<TryoutScore> = {}): TryoutScore => ({ id: `m${seq++}`, tryoutId: 't', candidateId, stationId, sessionId: 's1', by, value, createdAt: ts, updatedAt: `2026-11-23T00:00:${String(seq % 60).padStart(2, '0')}.000Z`, ...over });

describe('pasting a list of kids', () => {
  it('reads one kid per line with commas, and a leading number', () => {
    const got = parseCandidateList('Alex Rivers, RHP, OF, Storm 13u\n#12 Ben Cole, SS\n7. Cy Dunn\n\n  ');
    expect(got).toEqual([
      { name: 'Alex Rivers', number: undefined, positions: 'RHP', team: 'OF', note: 'Storm 13u' },
      { name: 'Ben Cole', number: '12', positions: 'SS', team: undefined, note: undefined },
      { name: 'Cy Dunn', number: '7', positions: undefined, team: undefined, note: undefined }
    ]);
  });
  it('reads rows copied from a sign-up sheet by their headings and drops birthdays, parents and phones', () => {
    const sheet = ['Name\tDOB\tGrade\tParent\tPhone\tTeam\t1st position\t2nd position', 'Alex Rivers\t4/9/2014\t7\tPat Rivers\t5550100\tStorm 13u\tRHP\tOF', 'Ben Cole\t3/26/2014\t7\tSam Cole\t555-0101\tHawks\t3\tP'].join('\n');
    const got = parseCandidateList(sheet);
    expect(got).toEqual([
      { name: 'Alex Rivers', number: undefined, positions: 'RHP, OF', team: 'Storm 13u', note: 'Grade 7' },
      { name: 'Ben Cole', number: undefined, positions: '3, P', team: 'Hawks', note: 'Grade 7' }
    ]);
    const all = JSON.stringify(got);
    for (const leak of ['2014', 'Pat', 'Sam Cole', '5550100', '555-0101']) expect(all).not.toContain(leak);
  });
  it('skips blank lines and the same name twice', () => {
    expect(parseCandidateList('Alex Rivers\nalex rivers\n')).toHaveLength(1);
    expect(parseCandidateList('   \n')).toEqual([]);
  });
});

describe('the board', () => {
  const kids = [kid('a', 'Alex', { number: '12' }), kid('b', 'Ben', { number: '7' }), kid('c', 'Cy'), kid('h', 'Hidden', { hidden: true })];
  it('averages the coaches, each counted once however many nights he scored', () => {
    const scores = [mark('a', 'gb', 'Deren', 4), mark('a', 'gb', 'Deren', 2, { sessionId: 's2' }), mark('a', 'gb', 'Aaron', 5)];
    const row = buildBoard(tryout(), kids, scores).find((r) => r.candidate.id === 'a')!;
    const gb = row.cells.find((c) => c.stationId === 'gb')!;
    // Deren's two nights average to 3; with Aaron's 5 the station is 4, not (4+2+5)/3
    expect(gb.byCoach).toEqual([{ by: 'Aaron', value: 5 }, { by: 'Deren', value: 3 }]);
    expect(gb.avg).toBe(4);
    expect(gb.split).toBe(true);
    expect(row.coaches).toEqual(['Aaron', 'Deren']);
  });
  it('leaves an unscored station out of the overall instead of counting a zero', () => {
    const row = buildBoard(tryout(), kids, [mark('b', 'gb', 'Deren', 4), mark('b', 'hit', 'Deren', 2)]).find((r) => r.candidate.id === 'b')!;
    expect(row.overall).toBe(3);
    expect(row.stationsScored).toBe(2);
    expect(row.cells.find((c) => c.stationId === 'pit')!.avg).toBeUndefined();
    expect(fmt(row.cells.find((c) => c.stationId === 'pit')!.avg)).toBe('–');
    expect(fmt(3.25)).toBe('3.3');
  });
  it('flags coaches 2 or more apart and not coaches 1 apart', () => {
    const rows = buildBoard(tryout(), kids, [mark('a', 'hit', 'Deren', 4), mark('a', 'hit', 'Aaron', 3), mark('b', 'hit', 'Deren', 5), mark('b', 'hit', 'Aaron', 3)]);
    expect(rows.find((r) => r.candidate.id === 'a')!.anySplit).toBe(false);
    expect(rows.find((r) => r.candidate.id === 'b')!.anySplit).toBe(true);
  });
  it('a cleared mark, a hidden station and a hidden kid are left out', () => {
    const rows = buildBoard(tryout(), kids, [mark('a', 'gb', 'Deren', undefined), mark('a', 'old', 'Deren', 5), mark('h', 'gb', 'Deren', 5)]);
    expect(rows.map((r) => r.candidate.id)).toEqual(['b', 'a', 'c']); // number order: 7, 12, none
    const a = rows.find((r) => r.candidate.id === 'a')!;
    expect(a.overall).toBeUndefined();
    expect(a.cells.map((c) => c.stationId)).toEqual(['gb', 'hit', 'pit']);
  });
  it('one night at a time, or both', () => {
    const scores = [mark('a', 'gb', 'Deren', 2), mark('a', 'gb', 'Deren', 4, { sessionId: 's2' })];
    expect(buildBoard(tryout(), kids, scores, { sessionId: 's1' })[1].overall).toBe(2);
    expect(buildBoard(tryout(), kids, scores, { sessionId: 's2' })[1].overall).toBe(4);
    expect(buildBoard(tryout(), kids, scores)[1].overall).toBe(3);
  });
  it('a coach leans once: his latest night, and his latest tap that night', () => {
    const scores = [
      mark('a', LEAN_STATION, 'Deren', 2), mark('a', LEAN_STATION, 'Deren', 3, { sessionId: 's2' }),
      mark('a', LEAN_STATION, 'Aaron', 1), mark('a', LEAN_STATION, 'Matt', 2)
    ];
    const a = buildBoard(tryout(), kids, scores).find((r) => r.candidate.id === 'a')!;
    expect(a.leans).toEqual({ yes: ['Deren'], maybe: ['Matt'], no: ['Aaron'] });
    // the lean is not a station and does not move the overall
    expect(a.overall).toBeUndefined();
    expect(buildBoard(tryout(), kids, scores, { sessionId: 's1' }).find((r) => r.candidate.id === 'a')!.leans.maybe).toEqual(['Deren', 'Matt']);
  });
  it('carries notes with who wrote them and where', () => {
    const scores = [mark('a', 'gb', 'Deren', 4, { note: 'soft hands' }), mark('a', NOTE_STATION, 'Aaron', undefined, { note: 'great kid', sessionId: 's2' })];
    const a = buildBoard(tryout(), kids, scores).find((r) => r.candidate.id === 'a')!;
    expect(a.notes).toEqual([{ by: 'Deren', sessionId: 's1', stationId: 'gb', text: 'soft hands' }, { by: 'Aaron', sessionId: 's2', stationId: NOTE_STATION, text: 'great kid' }]);
    expect(a.coaches).toEqual(['Aaron', 'Deren']);
  });
  it('sorts by overall or a station with the unscored last, and by name', () => {
    const scores = [mark('a', 'gb', 'Deren', 2), mark('a', 'hit', 'Deren', 5), mark('b', 'gb', 'Deren', 4)];
    const rows = buildBoard(tryout(), kids, scores);
    expect(sortBoard(rows, 'overall').map((r) => r.candidate.id)).toEqual(['b', 'a', 'c']);
    expect(sortBoard(rows, 'hit').map((r) => r.candidate.id)).toEqual(['a', 'b', 'c']);
    expect(sortBoard(rows, 'name').map((r) => r.candidate.name)).toEqual(['Alex', 'Ben', 'Cy']);
    expect(sortBoard(rows, 'number').map((r) => r.candidate.id)).toEqual(['b', 'a', 'c']);
  });
  it('the printed board says coaches only and shows each coach where they differ', () => {
    const scores = [mark('a', 'gb', 'Deren', 5), mark('a', 'gb', 'Aaron', 2, { note: 'slow <feet>' }), mark('a', LEAN_STATION, 'Deren', 3)];
    const rows = buildBoard(tryout(), [kid('a', 'Alex', { number: '12', positions: 'SS', team: 'Storm', decision: 'waitlist', decisionNote: 'see night 2' })], scores);
    const html = renderBoardHtml(tryout(), rows, { sessionLabel: 'Both nights', coaches: ['Aaron', 'Deren'], asOf: 'Nov 23' });
    expect(html).toContain('For coaches only');
    expect(html).not.toContain('<img');
    expect(html).toContain('<span class="pill">Coaches only</span>');
    expect(html).toContain('@page{size:portrait');
    const team = { id: 't', name: 'Storm 12U', ageGroup: '12U', createdAt: '', updatedAt: '', brand: { programName: 'Storm Baseball', primary: '#7A1F2B' } } as any;
    const branded = renderBoardHtml(tryout(), rows, { sessionLabel: 'Both nights', coaches: ['Aaron', 'Deren'], asOf: 'Nov 23', brand: { team } });
    expect(branded).toContain('<div class="ln">Storm Baseball</div>');
    expect(branded).toContain('background:#7a1f2b');
    expect(branded).not.toContain('Stewards');
    expect(branded).not.toContain('class="wm"');
    const house = renderBoardHtml(tryout(), rows, { sessionLabel: 'Both nights', coaches: ['Aaron', 'Deren'], asOf: 'Nov 23', brand: { team: { ...team, brand: undefined } } });
    expect(house).toContain('<img class="wm" src="data:image/png;base64,');
    expect(house).toContain('alt="Warriors Baseball"');
    expect(house).toContain('Stewards Sports Guthrie | Baseball Development');
    expect(branded).toContain('For coaches only');
    expect(html).toContain('#12 Alex');
    expect(html).toContain('class="split">3.5');
    // The marks run across: a row per coach, a column per station, his own average at the end.
    expect(html).toContain('<th>Coach</th><th>Ground balls</th>');
    expect(html).toContain('<tr><td><strong>Aaron</strong></td><td class="split">2.0</td>');
    expect(html).toContain('<tr><td><strong>Deren</strong></td><td class="split">5.0</td>');
    expect(html).toContain('<tr class="tot"><td><strong>Average</strong></td><td class="split"><strong>3.5</strong></td>');
    expect(html).not.toMatch(/\d of \d+ stations/); // Deren: "I don't know what seven of seven means"
    expect(html).toContain('<strong>Take him?</strong> Yes: Deren');
    expect(html).toContain('Decision:</strong> Waitlist. see night 2');
    expect(html).toContain('1 / 0 / 0');
    expect(html).toContain('Waitlist');
    expect(html).toContain('slow &lt;feet&gt;');
    expect(html).not.toContain('Retired');
  });
  it('the report shows only the kids who were marked and the stations that were run, and says what it left out', () => {
    const kids = [kid('a', 'Alex', { number: '1' }), kid('b', 'Ben', { number: '2' }), kid('c', 'Cy', { number: '3' }), kid('d', 'Dov', { number: '4' })];
    const scores = [mark('a', 'gb', 'Deren', 4), mark('a', 'gb', 'Aaron', 3), mark('b', 'gb', 'Aaron', 2), mark('c', NOTE_STATION, 'Aaron', undefined, { note: 'Late, only saw him throw' })];
    const html = renderBoardHtml(tryout(), buildBoard(tryout(), kids, scores, { sessionId: 's1' }), { sessionLabel: 'Night 1', coaches: ['Aaron', 'Deren'], asOf: 'Nov 23', sessionId: 's1' });
    expect(html).toContain('#1 Alex');
    expect(html).toContain('#2 Ben');
    expect(html).toContain('#3 Cy'); // a note alone means he was there
    expect(html).not.toContain('Dov');
    expect(html).not.toContain('Yes / Maybe / No'); // nobody leaned, so the column is not there
    expect(html).not.toContain('<th>Decision</th>');
    expect(html).toContain('<th>Ground balls</th>');
    expect(html).not.toContain('<th>Hitting</th>');
    expect(html).not.toContain('<th>Pitching</th>');
    expect(html).toContain('Stations nobody scored, left out: Hitting, Pitching.');
    expect(html).toContain('1 kid on the list had no marks and is left out.');
    expect(html).not.toMatch(/\d of \d/);
    // what was left out is said under the summary it explains, before the kids
    expect(html.indexOf('left out')).toBeLessThan(html.indexOf('Kid by kid'));
  });
  it('the PDF is a real PDF with the same kids, stations and notes as the page', () => {
    const kids = [kid('a', 'Alex', { number: '1', wearing: { s1: 'bright green shirt' } }), kid('b', 'Ben'), kid('d', 'Dov')];
    const scores = [mark('a', 'gb', 'Deren', 5, { note: 'Soft hands' }), mark('a', 'gb', 'Aaron', 2), mark('b', 'gb', 'Aaron', 3, { note: 'Fields off to the side' }), mark('a', LEAN_STATION, 'Deren', 3)];
    const team = { id: 't', name: 'Warriors 13U', ageGroup: '13U', createdAt: '', updatedAt: '' } as any;
    const rows = buildBoard(tryout(), kids, scores, { sessionId: 's1' });
    const bytes = buildTryoutPdf(tryout(), rows, { sessionLabel: 'Night 1', coaches: ['Aaron', 'Deren'], asOf: 'Nov 23', sessionId: 's1', brand: { team } }, false);
    const pdf = latin1(bytes);
    expect(pdf.startsWith('%PDF-')).toBe(true);
    for (const want of ['TRYOUT REPORT', 'COACHES ONLY', '#1 Alex', 'Ben', 'Ground balls', 'Soft hands', 'Fields off to the side', 'Wearing: bright green shirt', 'Stewards Sports Guthrie | Baseball Development', 'Page 1 of 1', 'For coaches only']) expect(pdf).toContain(want);
    expect(pdf).not.toContain('Dov');
    expect(pdf).not.toContain('(Hitting');
    expect(pdf).toContain('/Subtype /Image'); // the wordmark is in it
    // No team: still a PDF, no artwork.
    const plain = latin1(buildTryoutPdf(tryout(), rows, { sessionLabel: 'Night 1', coaches: [], asOf: 'Nov 23' }, false));
    expect(plain.startsWith('%PDF-')).toBe(true);
    expect(plain).not.toContain('/Subtype /Image');
    expect(pdfSafe('Zoë – “quick” • José Ruiz… Łukasz 北')).toBe('Zoë - "quick" - José Ruiz... Lukasz ?');
    expect(tryoutPdfName(tryout(), 'Mon, Nov 23')).toBe('Warriors-tryouts-Mon-Nov-23.pdf');
  });
  it('a long report with many kids and a wall of notes still builds, on several pages', () => {
    const kids = Array.from({ length: 30 }, (_, i) => kid('k' + i, 'Kid ' + i));
    const scores = kids.flatMap((k, i) => [mark(k.id, 'gb', 'Deren', 1 + (i % 5), { note: 'A long note about footwork and hands. '.repeat(6) }), mark(k.id, 'hit', 'Aaron', 1 + ((i + 2) % 5), { note: 'Another long note. '.repeat(i === 3 ? 400 : 4) }), mark(k.id, 'pit', 'Matt', 3)]);
    const pdf = latin1(buildTryoutPdf(tryout(), buildBoard(tryout(), kids, scores), { sessionLabel: 'All nights together', coaches: ['Aaron', 'Deren', 'Matt'], asOf: 'Nov 30' }, false));
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(Number(/Page 1 of (\d+)/.exec(pdf)?.[1])).toBeGreaterThan(5);
    expect(pdf).toContain('(Kid 29');
  });
  it('each coach has his own average across the stations he scored, which shows who marks hard', () => {
    const rows = buildBoard(tryout(), [kid('a', 'Alex')], [mark('a', 'gb', 'Aaron', 1), mark('a', 'hit', 'Aaron', 2), mark('a', 'gb', 'Matt', 4), mark('a', 'hit', 'Matt', 5), mark('a', 'pit', 'Matt', 3)]);
    const { ran } = reportScope(tryout(), rows);
    const m = kidMarks(rows[0], ran);
    expect(m.scorers).toEqual(['Aaron', 'Matt']);
    expect(m.stations.map((x) => x.st.label)).toEqual(['Ground balls', 'Hitting', 'Pitching']);
    expect(m.coachAvg).toEqual({ Aaron: 1.5, Matt: 4 });
  });
  it('a full report is compact: two kids, seven stations, three coaches and a page of notes fit two pages', () => {
    const labels = ['Playing catch', 'Ground balls', 'Fly balls', 'Pitcher', 'Hitting', 'Speed and athleticism', 'Coachability and effort'];
    const t: Tryout = { ...tryout(), stations: labels.map((label, i) => ({ id: `x${i}`, label })) };
    const long = 'Showed good hustle and effort. Lacked smoothness fielding and had a tendency to stab at the ball with the glove instead of working through it. Arm accuracy was good.';
    const kids = [kid('a', 'Alex Rivers', { positions: 'CF / 2B', team: 'Hawks' }), kid('b', 'Ben Cole', { positions: '2B / P', team: 'Storm' })];
    const scores = kids.flatMap((k) => t.stations.flatMap((st, j) => [
      mark(k.id, st.id, 'Aaron', 1 + (j % 3), { note: j === 4 ? undefined : j % 2 ? long : 'Good form but lacked arm strength. Very coachable.' }),
      mark(k.id, st.id, 'Deren', 2, { note: j < 5 ? 'Caught up to the ball about half the time, but not consistently.' : undefined }),
      mark(k.id, st.id, 'Matt', 3, { note: j % 3 === 1 ? 'Soft hands when he sets his feet.' : undefined })
    ]));
    const rows = buildBoard(t, kids, scores, { sessionId: 's1' });
    const pdf = latin1(buildTryoutPdf(t, rows, { sessionLabel: 'Night 1', coaches: ['Aaron', 'Deren', 'Matt'], asOf: 'Dec 1, 8:10 AM', sessionId: 's1' }, false));
    expect(Number(/Page 1 of (\d+)/.exec(pdf)?.[1])).toBeLessThanOrEqual(2);
    expect(pdf).not.toMatch(/\d of 7\b/);
    // every coach's notes are in it, with the station in front
    for (const want of ['Aaron', 'Deren', 'Matt', 'Ground balls: ', 'Soft hands when he sets his feet.']) expect(pdf).toContain(want);
  });
  it('a coach whose notes run past the foot of a page is named again at the top of the next', () => {
    const kids = [kid('a', 'Alex')];
    const scores = [mark('a', 'gb', 'Deren', 3), ...Array.from({ length: 40 }, (_, i) => mark('a', NOTE_STATION, 'Aaron', undefined, { id: `long${i}`, sessionId: i % 2 ? 's1' : 's2', note: `A long note about footwork and hands, number ${i}, that takes up more than one line of the page.` } as any))];
    const pdf = latin1(buildTryoutPdf(tryout(), buildBoard(tryout(), kids, scores), { sessionLabel: 'All nights together', coaches: ['Aaron', 'Deren'], asOf: 'Nov 30' }, false));
    expect(Number(/Page 1 of (\d+)/.exec(pdf)?.[1])).toBeGreaterThan(1);
    expect(pdf).toContain('Aaron, continued');
    expect(pdf).toContain('number 39');
  });
  it('every note sits under its kid, grouped by the coach who wrote it, with the station it was about', () => {
    const kids = [kid('a', 'Alex'), kid('b', 'Ben')];
    const scores = [
      mark('a', 'gb', 'Deren', 4, { note: 'Soft hands' }), mark('a', 'hit', 'Aaron', 3, { note: 'Sits back on everything' }), mark('a', NOTE_STATION, 'Aaron', undefined, { note: 'Great kid, hustles' }),
      mark('b', 'gb', 'Matt', 2, { note: 'Fields off to the side' })
    ];
    const html = renderBoardHtml(tryout(), buildBoard(tryout(), kids, scores, { sessionId: 's1' }), { sessionLabel: 'Night 1', coaches: ['Aaron', 'Deren', 'Matt'], asOf: 'Nov 23', sessionId: 's1' });
    const alex = html.slice(html.indexOf('<h3>Alex</h3>'), html.indexOf('<h3>Ben</h3>'));
    const ben = html.slice(html.indexOf('<h3>Ben</h3>'));
    expect(html.indexOf('<h3>Alex</h3>')).toBeGreaterThan(0);
    expect(alex).toContain('<strong>Aaron</strong><ul><li><span class="st">Hitting:</span> Sits back on everything</li><li>Great kid, hustles</li></ul>');
    expect(alex).toContain('<strong>Deren</strong><ul><li><span class="st">Ground balls:</span> Soft hands</li></ul>');
    expect(alex).not.toContain('Fields off to the side');
    expect(ben).toContain('<strong>Matt</strong><ul><li><span class="st">Ground balls:</span> Fields off to the side</li></ul>');
    expect(ben).not.toContain('Soft hands');
  });
});

describe('helpers', () => {
  it('picks tonight, else the latest night already here, else the first', () => {
    expect(currentSession(tryout(), '2026-11-23')).toBe('s1');
    expect(currentSession(tryout(), '2026-11-30')).toBe('s2');
    expect(currentSession(tryout(), '2026-11-26')).toBe('s1');
    expect(currentSession(tryout(), '2026-11-01')).toBe('s1');
    expect(currentSession(tryout(), '2026-12-25')).toBe('s2');
  });
  it('counts what one coach has marked for a kid tonight', () => {
    const scores = [mark('a', 'gb', 'Deren', 4), mark('a', 'hit', 'Deren', undefined), mark('a', 'pit', 'Aaron', 3), mark('a', 'old', 'Deren', 3), mark('a', 'gb', 'Deren', 2, { sessionId: 's2' })];
    expect(myProgress(tryout(), 'a', 's1', 'Deren', scores)).toEqual({ done: 1, of: 3 });
    expect(coachCounts(tryout(), scores)).toEqual([{ by: 'Aaron', marks: 1 }, { by: 'Deren', marks: 3 }]);
  });
  it('sorts kids by number as a number, then name', () => {
    expect(sortCandidates([kid('1', 'Zed', { number: '12' }), kid('2', 'Amy'), kid('3', 'Bo', { number: '7' }), kid('4', 'Al')]).map((c) => c.name)).toEqual(['Bo', 'Zed', 'Al', 'Amy']);
  });
  it('what a kid is wearing is kept per night; with no night asked, the latest night written down', () => {
    const c = kid('a', 'Alex', { wearing: { s1: 'bright green shirt' } });
    expect(wearingOn(c, tryout(), 's1')).toBe('bright green shirt');
    expect(wearingOn(c, tryout(), 's2')).toBeUndefined();
    expect(wearingOn(c, tryout())).toBe('bright green shirt');
    expect(wearingOn(kid('b', 'Ben', { wearing: { s1: 'red hat', s2: 'gray hoodie' } }), tryout())).toBe('gray hoodie');
    expect(wearingOn(kid('c', 'Cy'), tryout())).toBeUndefined();
    const marks = [mark('a', 'gb', 'Deren', 4), mark('a', 'gb', 'Deren', 4, { sessionId: 's2' })];
    const html = renderBoardHtml(tryout(), buildBoard(tryout(), [c], marks, { sessionId: 's1' }), { sessionLabel: 'Night 1', coaches: [], asOf: 'Nov 23', sessionId: 's1' });
    expect(html).toContain('Wearing: bright green shirt');
    expect(renderBoardHtml(tryout(), buildBoard(tryout(), [c], marks, { sessionId: 's2' }), { sessionLabel: 'Night 2', coaches: [], asOf: 'Nov 30', sessionId: 's2' })).not.toContain('Wearing');
  });
  it('the starting stations cover the plan and can be hidden', () => {
    expect(DEFAULT_STATIONS).toEqual(['Catch play', 'Ground balls', 'Fly balls', 'Pitching', 'Catching', 'Hitting', 'Speed and athleticism', 'Coachability and effort']);
    expect(visibleStations(tryout()).map((s) => s.id)).toEqual(['gb', 'hit', 'pit']);
  });
});

describe('storage', () => {
  it('marking the same thing twice updates one record; clearing keeps the note', async () => {
    const d = fresh();
    const t = await createTryout({ name: 'Warriors tryouts', stations: DEFAULT_STATIONS.map((label) => ({ label })), sessions: [{ label: 'Night 1', date: '2026-11-23' }] }, d);
    const c = await addCandidate(t.id, { name: ' Alex Rivers ', number: '12', positions: ' ', team: 'Storm', wearing: { [t.sessions[0].id]: ' bright green shirt ', other: '  ' } }, d);
    expect(c).toMatchObject({ name: 'Alex Rivers', number: '12', team: 'Storm', wearing: { [t.sessions[0].id]: 'bright green shirt' } });
    expect(c.positions).toBeUndefined();
    const key = { tryoutId: t.id, candidateId: c.id, stationId: t.stations[0].id, sessionId: t.sessions[0].id, by: 'Deren' };
    await setScore({ ...key, value: 3 }, d);
    await setScore({ ...key, note: 'quick release' }, d);
    await setScore({ ...key, value: 5 }, d);
    expect(await d.tryoutScores.count()).toBe(1);
    expect(await d.tryoutScores.get(scoreId(t.id, c.id, t.stations[0].id, t.sessions[0].id, 'deren '))).toMatchObject({ value: 5, note: 'quick release', by: 'Deren' });
    await setScore({ ...key, value: null }, d);
    const cleared = (await d.tryoutScores.toArray())[0];
    expect(cleared.value).toBeUndefined();
    expect(cleared.note).toBe('quick release');
    await setScore({ ...key, by: 'Aaron', value: 2 }, d);
    expect(await d.tryoutScores.count()).toBe(2);
  });
  it('editing keeps what was not touched, and deleting a tryout removes everything in it and leaves tombstones', async () => {
    const d = fresh();
    const t = await createTryout({ name: 'A', stations: [{ label: 'Hitting' }], sessions: [{ label: 'Night 1', date: '2026-11-23' }] }, d);
    const other = await createTryout({ name: 'B', stations: [{ label: 'Hitting' }], sessions: [{ label: 'Night 1', date: '2026-11-23' }] }, d);
    const c = await addCandidate(t.id, { name: 'Alex' }, d);
    const keep = await addCandidate(other.id, { name: 'Ben' }, d);
    await updateCandidate(c.id, { decision: 'offer' }, d);
    await updateTryout(t.id, { stations: [...t.stations, { id: 'x', label: 'Bunting' }] }, d);
    expect((await d.candidates.get(c.id))!.name).toBe('Alex');
    expect((await d.tryouts.get(t.id))!.stations.map((s) => s.label)).toEqual(['Hitting', 'Bunting']);
    await setScore({ tryoutId: t.id, candidateId: c.id, stationId: t.stations[0].id, sessionId: t.sessions[0].id, by: 'Deren', value: 4 }, d);
    await deleteTryout(t.id, d);
    expect([await d.tryouts.count(), await d.candidates.count(), await d.tryoutScores.count()]).toEqual([1, 1, 0]);
    expect((await d.candidates.toArray())[0].id).toBe(keep.id);
    expect((await d.tombstones.toArray()).map((x) => x.tbl).sort()).toEqual(['candidates', 'tryoutScores', 'tryouts']);
    void getSettings; void saveSettings;
  });
});
