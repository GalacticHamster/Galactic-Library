import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { normalizeProviderItem, rebuildCanonicalItems } from '../src/lib/models.js';
import { matchItems } from '../src/lib/matcher.js';
import { identityConflicts, identityEvidence, sameEditionEvidence } from '../src/lib/identity.js';
import { validateMetadata } from '../src/lib/metadata-validation.js';
import { VALIDATION_ALGORITHM_VERSION } from '../src/lib/validation-certificate.js';

const policy = globalThis.LibraryMatchingPolicy;

test('S1: shared matching policy is version-stamped, matches pin, and bumped validation algorithm version', () => {
  const pin = JSON.parse(fs.readFileSync(new URL('./matching-policy-pin.json', import.meta.url), 'utf8'));
  const raw = fs.readFileSync(new URL('../src/lib/matching-policy.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const block = raw.slice(raw.indexOf('// BEGIN SHARED MATCHING POLICY'), raw.indexOf('// END SHARED MATCHING POLICY') + '// END SHARED MATCHING POLICY'.length);
  assert.equal(policy.POLICY_VERSION, pin.policyVersion);
  assert.equal(policy.NORMALIZER_VERSION, pin.normalizerVersion);
  assert.equal(crypto.createHash('sha256').update(block).digest('hex'), pin.sha256);
  assert.notEqual(VALIDATION_ALGORITHM_VERSION, 'database-validation-2026-10-16-provider-differences-v1');
  assert.match(VALIDATION_ALGORITHM_VERSION, /phase(?:1d-identity|2c-entitlements)/u);
});

test('S2: trademark/service-mark/registered/copyright stripped before NFKC; particle surnames; subtitled dotted acronyms', () => {
  // Trademark symbols must not expand to TM/SM during NFKC.
  assert.equal(policy.presentationTitle('Hollow Knight™', 'game'), policy.presentationTitle('Hollow Knight', 'game'));
  assert.equal(policy.presentationTitle('DOOM™: Eternal®', 'game'), policy.presentationTitle('Doom: Eternal', 'game'));
  assert.equal(policy.presentationTitle('Brand℠ App©', 'software'), policy.presentationTitle('Brand App', 'software'));
  assert.equal(policy.presentationTitle('TMNT', 'book'), 'tmnt');

  // Particle surnames preserve full compound surname when comparing middle initials / omitted middle names.
  assert.equal(policy.authorRelation(['Ursula K. Le Guin'], ['Ursula Le Guin']), 'variant');
  assert.equal(policy.authorRelation(['Ursula K. Le Guin'], ['Le Guin, Ursula K.']), 'same');
  assert.equal(policy.authorRelation(['U. K. Le Guin'], ['Ursula K. Le Guin']), 'variant');
  assert.equal(policy.authorRelation(['Ursula K. Le Guin'], ['Ursula M. Le Guin']), 'different');
  assert.equal(policy.authorRelation(['Vincent van Gogh'], ['V. van Gogh']), 'variant');
  assert.equal(policy.authorRelation(['Vincent W. van Gogh'], ['Vincent van Gogh']), 'variant');
  assert.equal(policy.authorRelation(['Ludwig von Mises'], ['L. von Mises']), 'variant');
  assert.equal(policy.authorRelation(['Gabriel de la Torre'], ['G. de la Torre']), 'variant');
  assert.equal(policy.authorRelation(['Leonardo di Caprio'], ['L. di Caprio']), 'variant');

  // Subtitled dotted game initialisms match their undotted forms.
  const stalker = normalizeProviderItem({ provider: 'steam', providerItemId: '4500', title: 'S.T.A.L.K.E.R.: Shadow of Chernobyl', mediaType: 'game', ownership: 'owned' });
  const fear2 = normalizeProviderItem({ provider: 'gog', providerItemId: 'fear-2', title: 'F.E.A.R. 2: Project Origin', mediaType: 'game', ownership: 'owned' });
  assert.equal(matchItems({ [stalker.id]: stalker }, [{ title: 'STALKER: Shadow of Chernobyl', mediaType: 'game' }])[0].owned, true);
  assert.equal(matchItems({ [fear2.id]: fear2 }, [{ title: 'FEAR 2: Project Origin', mediaType: 'game' }])[0].owned, true);

  // Normalization idempotence.
  for (const title of ['Hollow Knight™', 'S.T.A.L.K.E.R.: Shadow of Chernobyl', 'The Sandman Vol. 02 (Digital)', 'Example® Book©']) {
    const once = policy.presentationTitle(title, 'book');
    assert.equal(policy.presentationTitle(once, 'book'), once);
  }
});

test('S3: Steam AppID matches renamed games across Steam/Humble/Fanatical, blocks conflicts, and isolates DLC', () => {
  // validateMetadata accepts steamAppId on steam, humble, and fanatical; rejects non-numeric.
  for (const provider of ['steam', 'humble', 'fanatical']) {
    assert.equal(validateMetadata(provider, { steamAppId: '578080' }).steamAppId, '578080');
    assert.throws(() => validateMetadata(provider, { steamAppId: 'not-a-number' }));
  }

  // Renamed product matches Owned by Steam AppID across providers.
  const pubg = normalizeProviderItem({ provider: 'steam', providerItemId: '578080', title: "PLAYERUNKNOWN'S BATTLEGROUNDS", mediaType: 'game', ownership: 'owned' });
  const hbRename = matchItems({ [pubg.id]: pubg }, [{ title: 'PUBG: BATTLEGROUNDS', mediaType: 'game', identifiers: { steamAppId: '578080' } }])[0];
  assert.equal(hbRename.owned, true);
  assert.match(hbRename.matches[0].reason, /Steam AppID/u);

  const fanCs = normalizeProviderItem({ provider: 'fanatical', providerItemId: 'fan-csgo', title: 'Counter-Strike: Global Offensive', mediaType: 'game', ownership: 'owned', metadata: { steamAppId: '730', steamAppIdVerified: true } });
  const cs2 = matchItems({ [fanCs.id]: fanCs }, [{ title: 'Counter-Strike 2', mediaType: 'game', identifiers: { steamAppId: '730' } }])[0];
  assert.equal(cs2.owned, true);

  // Humble record with explicit steamAppId also matches.
  const humbleGame = normalizeProviderItem({ provider: 'humble', providerItemId: 'hb-578080', title: 'Legacy PUBG Title', mediaType: 'game', ownership: 'owned', metadata: { steamAppId: '578080' } });
  assert.equal(matchItems({ [humbleGame.id]: humbleGame }, [{ title: 'PUBG: BATTLEGROUNDS', mediaType: 'game', identifiers: { steamAppId: '578080' } }])[0].owned, true);

  // Conflicting Steam AppIDs degrade identical title to Possible (never Owned).
  const a = normalizeProviderItem({ provider: 'steam', providerItemId: '900000', title: 'Synthetic Game A', mediaType: 'game', ownership: 'owned' });
  const conflict = matchItems({ [a.id]: a }, [{ title: 'Synthetic Game A', mediaType: 'game', identifiers: { steamAppId: '910000' } }])[0];
  assert.equal(conflict.owned, false);
  assert.equal(conflict.possibleMatches.length, 1);
  assert.match(conflict.possibleMatches[0].reason, /Steam AppID/u);

  // Steam DLC (game-addon with parentProviderItemId) must never inherit base-game Steam AppID identity.
  const dlc = normalizeProviderItem({ provider: 'steam', providerItemId: '578080', title: 'Example Expansion', mediaType: 'game-addon', ownership: 'owned', metadata: { parentProviderItemId: '70' } });
  assert.equal(identityEvidence(dlc).steamAppId, '');
  assert.equal(matchItems({ [dlc.id]: dlc }, [{ title: 'PUBG: BATTLEGROUNDS', mediaType: 'game', identifiers: { steamAppId: '578080' } }])[0].owned, false);

  // Canonical grouping keeps conflicting Steam AppIDs separate.
  const b = normalizeProviderItem({ provider: 'humble', providerItemId: 'hb-b', title: 'Synthetic Game A', mediaType: 'game', ownership: 'owned', metadata: { steamAppId: '910000' } });
  assert.equal(sameEditionEvidence(a, b), '');
  assert.equal(Object.keys(rebuildCanonicalItems({ [a.id]: a, [b.id]: b })).length, 2);

  // Historical record without steamAppId still matches by title (neutral missing metadata).
  const legacy = normalizeProviderItem({ provider: 'humble', providerItemId: 'old-1', title: 'Hollow Knight', mediaType: 'game', ownership: 'owned' });
  assert.equal(matchItems({ [legacy.id]: legacy }, [{ title: 'Hollow Knight', mediaType: 'game', identifiers: { steamAppId: '367520' } }])[0].owned, true);
});

test('S4: reliable contradictions degrade to Possible (never Owned) while missing metadata stays neutral and overrides win', () => {
  // Release year (game remake, >1 yr).
  const doom93 = normalizeProviderItem({ provider: 'steam', providerItemId: '2280', title: 'Doom', mediaType: 'game', ownership: 'owned', metadata: { publicationDate: '1993', developers: ['id Software'] } });
  const doom16 = matchItems({ [doom93.id]: doom93 }, [{ title: 'Doom', mediaType: 'game', publicationDate: '2016', developers: ['id Software'] }])[0];
  assert.equal(doom16.owned, false);
  assert.equal(doom16.possibleMatches.length, 1);
  assert.match(doom16.possibleMatches[0].reason, /release year/u);

  // Owning both Doom (1993) and Doom (2016): an undated offer is owned under either reading.
  // Differences between two saved copies alone are not a reason to downgrade (homonym policy is deferred).
  const doom16Lib = normalizeProviderItem({ provider: 'steam', providerItemId: '379720', title: 'Doom', mediaType: 'game', ownership: 'owned', metadata: { publicationDate: '2016', developers: ['id Software'] } });
  const undated = matchItems({ [doom93.id]: doom93, [doom16Lib.id]: doom16Lib }, [{ title: 'Doom', mediaType: 'game' }])[0];
  assert.equal(undated.owned, true);
  assert.equal(undated.matches.length, 2);
  // A dated offer still separates them: the 2016 offer owns the 2016 copy and only flags the 1993 one.
  const dated = matchItems({ [doom93.id]: doom93, [doom16Lib.id]: doom16Lib }, [{ title: 'Doom', mediaType: 'game', publicationDate: '2016' }])[0];
  assert.equal(dated.owned, true);
  assert.equal(dated.matches.length, 1);
  assert.equal(dated.possibleMatches.length, 1);
  assert.match(dated.possibleMatches[0].reason, /release year/u);

  // Two copies sharing a validated ISBN with differing provider dates (printing or digital release)
  // remain one owned edition, as in 1.1.0.
  const kindleCopy = normalizeProviderItem({ provider: 'kindle', providerItemId: 'B000000001', title: 'Synthetic Novel', mediaType: 'book', ownership: 'owned', metadata: { authors: ['Synthetic Author'], isbn: '9780306406157', publicationDate: '2012-05-01' } });
  const humbleCopy = normalizeProviderItem({ provider: 'humble', providerItemId: 'p1:product:n1', title: 'Synthetic Novel', mediaType: 'book', ownership: 'owned', metadata: { authors: ['Synthetic Author'], isbn: '9780306406157', publicationDate: '2016' } });
  const copies = { [kindleCopy.id]: kindleCopy, [humbleCopy.id]: humbleCopy };
  assert.equal(Object.keys(rebuildCanonicalItems(copies)).length, 1);
  assert.equal(matchItems(copies, [{ title: 'Synthetic Novel', mediaType: 'book', identifiers: { isbn: '9780306406157' } }])[0].owned, true);
  assert.equal(matchItems(copies, [{ title: 'Synthetic Novel', mediaType: 'book', authors: ['Synthetic Author'] }])[0].owned, true);

  // Same release year within 1 yr tolerance stays Owned.
  const withinTol = matchItems({ [doom93.id]: doom93 }, [{ title: 'Doom', mediaType: 'game', publicationDate: '1994', developers: ['id Software'] }])[0];
  assert.equal(withinTol.owned, true);

  // Missing year stays neutral (Owned).
  const noYear = matchItems({ [doom93.id]: doom93 }, [{ title: 'Doom', mediaType: 'game' }])[0];
  assert.equal(noYear.owned, true);

  // Game developer conflict.
  const prey06 = normalizeProviderItem({ provider: 'steam', providerItemId: '3970', title: 'Prey', mediaType: 'game', ownership: 'owned', metadata: { developers: ['Human Head Studios'] } });
  const prey17 = matchItems({ [prey06.id]: prey06 }, [{ title: 'Prey', mediaType: 'game', developers: ['Arkane Studios'] }])[0];
  assert.equal(prey17.owned, false);
  assert.equal(prey17.possibleMatches.length, 1);
  assert.match(prey17.possibleMatches[0].reason, /developer/u);

  // Audiobook narrator & abridgement conflicts.
  const hhFry = normalizeProviderItem({ provider: 'audible', providerItemId: 'B001', title: "The Hitchhiker's Guide to the Galaxy", mediaType: 'audiobook', ownership: 'owned', metadata: { authors: ['Douglas Adams'], narrators: ['Stephen Fry'], abridgement: 'unabridged' } });
  const hhAdams = matchItems({ [hhFry.id]: hhFry }, [{ title: "The Hitchhiker's Guide to the Galaxy", mediaType: 'audiobook', authors: ['Douglas Adams'], narrators: ['Douglas Adams'] }])[0];
  assert.equal(hhAdams.owned, false);
  assert.equal(hhAdams.possibleMatches.length, 1);
  assert.match(hhAdams.possibleMatches[0].reason, /narrator/u);

  const hhAbr = matchItems({ [hhFry.id]: hhFry }, [{ title: "The Hitchhiker's Guide to the Galaxy", mediaType: 'audiobook', authors: ['Douglas Adams'], abridgement: 'abridged' }])[0];
  assert.equal(hhAbr.owned, false);
  assert.match(hhAbr.possibleMatches[0].reason, /abridgement/u);

  // Book translator conflict vs same translator.
  const lesMis = normalizeProviderItem({ provider: 'humble', providerItemId: 'hb-lm', title: 'Les Misérables', mediaType: 'book', ownership: 'owned', metadata: { authors: ['Victor Hugo'], translators: ['Julie Rose'] } });
  const lesMisDiff = matchItems({ [lesMis.id]: lesMis }, [{ title: 'Les Misérables', mediaType: 'book', authors: ['Victor Hugo'], translators: ['Christine Donougher'] }])[0];
  assert.equal(lesMisDiff.owned, false);
  assert.match(lesMisDiff.possibleMatches[0].reason, /translator/u);
  const lesMisSame = matchItems({ [lesMis.id]: lesMis }, [{ title: 'Les Misérables', mediaType: 'book', authors: ['Victor Hugo'], translators: ['Julie Rose'] }])[0];
  assert.equal(lesMisSame.owned, true);

  // Comic printing / containsIssues conflict.
  const sandman9 = normalizeProviderItem({ provider: 'humble', providerItemId: 'sm-9', title: "The Sandman Vol. 2: The Doll's House", mediaType: 'book', ownership: 'owned', metadata: { series: ['The Sandman'], run: '1989', containsIssues: '9-16' } });
  const sandman8 = matchItems({ [sandman9.id]: sandman9 }, [{ title: "The Sandman Vol. 2: The Doll's House", mediaType: 'book', series: ['The Sandman'], run: '1989', containsIssues: '8-16' }])[0];
  assert.equal(sandman8.owned, false);
  assert.match(sandman8.possibleMatches[0].reason, /included issues/u);

  // Film director conflict (via identityConflicts directly).
  const movieA = { title: 'Dune', mediaType: 'movie', metadata: { directors: ['David Lynch'], publicationDate: '1984' } };
  const movieB = { title: 'Dune', mediaType: 'movie', metadata: { directors: ['Denis Villeneuve'], publicationDate: '2021' } };
  assert.deepEqual(identityConflicts(movieA, movieB), ['release year', 'director']);
});

test('MATCH_ITEMS v1 ignores fields outside its contract, so undocumented request metadata cannot change results', async () => {
  const { handleExternalApiRequest, handleExternalApiRequestAsync } = await import('../src/lib/external-api.js');
  const doom = normalizeProviderItem({ provider: 'steam', providerItemId: '2280', title: 'Doom', mediaType: 'game', ownership: 'owned', metadata: { publicationDate: '1993' } });
  const database = { providerItems: { [doom.id]: doom }, providers: {}, providerProfiles: {} };
  const request = { type: 'MATCH_ITEMS', apiVersion: 1, items: [{ requestId: 'r1', title: 'Doom', mediaType: 'game', publicationDate: '2016', developers: ['Synthetic Studio'] }] };
  for (const response of [handleExternalApiRequest(database, request), await handleExternalApiRequestAsync(database, request)]) {
    assert.equal(response.ok, true);
    assert.equal(response.results[0].requestId, 'r1');
    assert.equal(response.results[0].owned, true);
  }
  // Steam AppIDs remain outside the v1 identifier allowlist.
  assert.equal(handleExternalApiRequest(database, { ...request, items: [{ title: 'Doom', mediaType: 'game', identifiers: { steamAppId: '2280' } }] }).ok, false);
});
