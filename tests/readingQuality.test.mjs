import { describe, it } from 'node:test';
import assert from 'node:assert';

import {
  analyzeCardCoverage,
  detectHallucinatedCards,
  buildNarrativeMetrics,
  buildCardAliases,
  buildDeckAwarePatterns,
  lookupCardByName,
  AMBIGUOUS_THOTH_EPITHETS,
  getSpreadDefinition,
  getSpreadKey,
  persistReadingMetrics
} from '../functions/lib/readingQuality.js';

class MockDB {
  constructor() {
    this.queries = [];
  }

  prepare(sql) {
    const query = { sql, bindings: [] };
    this.queries.push(query);
    return {
      bind: (...args) => {
        query.bindings = args;
        return {
          run: async () => ({ meta: { changes: 1 } })
        };
      }
    };
  }

  getLastQuery() {
    return this.queries[this.queries.length - 1];
  }
}

describe('spread alias canonicalization', () => {
  it('maps native names and keys to canonical definitions', () => {
    assert.deepStrictEqual(
      getSpreadDefinition('Three Card'),
      { key: 'threeCard', count: 3 }
    );
    assert.deepStrictEqual(
      getSpreadDefinition('celtic-cross'),
      { key: 'celtic', count: 10 }
    );
    assert.deepStrictEqual(
      getSpreadDefinition('Daily Draw'),
      { key: 'single', count: 1 }
    );
  });

  it('normalizes fallback keys to canonical spread keys', () => {
    assert.strictEqual(getSpreadKey('Unknown Spread', 'three-card'), 'threeCard');
    assert.strictEqual(getSpreadKey('Unknown Spread', 'daily-draw'), 'single');
  });
});

// =============================================================================
// buildCardAliases tests
// =============================================================================

describe('buildCardAliases', () => {
  describe('RWS deck (default)', () => {
    it('returns only canonical name for Major Arcana', () => {
      const card = lookupCardByName('The Fool');
      const aliases = buildCardAliases(card, 'rws-1909');
      assert.deepStrictEqual(aliases, ['The Fool']);
    });

    it('returns only canonical name for Minor Arcana', () => {
      const card = lookupCardByName('Two of Cups');
      const aliases = buildCardAliases(card, 'rws-1909');
      assert.ok(aliases.includes('Two of Cups'));
      assert.ok(aliases.includes('2 of Cups'));
      assert.ok(aliases.includes('II of Cups'));
    });

    it('returns only canonical name for court cards', () => {
      const card = lookupCardByName('Page of Cups');
      const aliases = buildCardAliases(card, 'rws-1909');
      assert.ok(aliases.includes('Page of Cups'));
      assert.ok(aliases.includes('Pg of Cups'));
    });
  });

  describe('Thoth deck', () => {
    it('includes Thoth Major aliases', () => {
      const card = lookupCardByName('The Magician');
      const aliases = buildCardAliases(card, 'thoth-a1');
      assert.ok(aliases.includes('The Magician'), 'Should include RWS name');
      assert.ok(aliases.includes('The Magus'), 'Should include Thoth alias');
    });

    it('includes court card transformations (Page → Princess)', () => {
      const card = lookupCardByName('Page of Cups');
      const aliases = buildCardAliases(card, 'thoth-a1');
      assert.ok(aliases.includes('Page of Cups'), 'Should include RWS name');
      assert.ok(aliases.includes('Princess of Cups'), 'Should include Thoth alias');
    });

    it('includes court card transformations (King → Knight)', () => {
      const card = lookupCardByName('King of Wands');
      const aliases = buildCardAliases(card, 'thoth-a1');
      assert.ok(aliases.includes('King of Wands'), 'Should include RWS name');
      assert.ok(aliases.includes('Knight of Wands'), 'Should include Thoth alias');
    });

    it('includes Thoth epithets for pip cards', () => {
      const card = lookupCardByName('Two of Wands');
      const aliases = buildCardAliases(card, 'thoth-a1');
      assert.ok(aliases.includes('Two of Wands'), 'Should include RWS name');
      assert.ok(aliases.includes('Dominion'), 'Should include epithet');
      assert.ok(aliases.some(a => a.includes('Dominion (Two of Wands)')), 'Should include full epithet form');
    });

    it('includes suit alias (Pentacles → Disks)', () => {
      const card = lookupCardByName('Three of Pentacles');
      const aliases = buildCardAliases(card, 'thoth-a1');
      assert.ok(aliases.includes('Three of Pentacles'), 'Should include RWS name');
      assert.ok(aliases.includes('Three of Disks'), 'Should include Thoth suit alias');
      assert.ok(aliases.includes('Works'), 'Should include epithet');
    });
  });

  describe('Marseille deck', () => {
    it('includes Marseille Major aliases', () => {
      const card = lookupCardByName('The Fool');
      const aliases = buildCardAliases(card, 'marseille-classic');
      assert.ok(aliases.includes('The Fool'), 'Should include RWS name');
      assert.ok(aliases.includes('Le Mat'), 'Should include Marseille alias');
    });

    it('includes Marseille court transformations (Page → Valet)', () => {
      const card = lookupCardByName('Page of Swords');
      const aliases = buildCardAliases(card, 'marseille-classic');
      assert.ok(aliases.includes('Page of Swords'), 'Should include RWS name');
      assert.ok(aliases.includes('Valet of Epees'), 'Should include Marseille alias');
    });

    it('includes Marseille suit aliases', () => {
      const card = lookupCardByName('Five of Pentacles');
      const aliases = buildCardAliases(card, 'marseille-classic');
      assert.ok(aliases.includes('Five of Pentacles'), 'Should include RWS name');
      assert.ok(aliases.includes('Five of Coins'), 'Should include Marseille suit');
    });
  });
});

// =============================================================================
// analyzeCardCoverage tests
// =============================================================================

describe('analyzeCardCoverage', () => {
  describe('RWS deck (default)', () => {
    it('finds coverage with exact RWS names', () => {
      const text = 'The **Page of Cups** suggests new emotional beginnings.';
      const cardsInfo = [{ card: 'Page of Cups', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'rws-1909');
      assert.strictEqual(result.coverage, 1);
      assert.deepStrictEqual(result.missingCards, []);
    });

    it('reports missing cards', () => {
      const text = 'This reading speaks of new beginnings.';
      const cardsInfo = [{ card: 'Page of Cups', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'rws-1909');
      assert.strictEqual(result.coverage, 0);
      assert.deepStrictEqual(result.missingCards, ['Page of Cups']);
    });

    it('recognizes numeric and roman shorthand for pip cards', () => {
      const text = 'The **IV of Cups** invites a quiet pause before moving on.';
      const cardsInfo = [{ card: 'Four of Cups', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'rws-1909');
      assert.strictEqual(result.coverage, 1, 'IV of Cups should count as Four of Cups');
    });

    it('tolerates minor misspellings in card names', () => {
      const text = '**The Magican** urges deliberate action.';
      const cardsInfo = [{ card: 'The Magician', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'rws-1909');
      assert.strictEqual(result.coverage, 1, 'Minor misspellings should count as coverage');
    });

    it('recognizes abbreviated court shorthand', () => {
      const text = 'The **K of Wands** pushes you toward bold leadership.';
      const cardsInfo = [{ card: 'King of Wands', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'rws-1909');
      assert.strictEqual(result.coverage, 1, 'K of Wands should count as King of Wands');
    });
  });

  describe('Thoth deck', () => {
    it('recognizes Princess as coverage for Page', () => {
      const text = 'The **Princess of Cups** brings emotional intuition.';
      const cardsInfo = [{ card: 'Page of Cups', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'thoth-a1');
      assert.strictEqual(result.coverage, 1, 'Princess should count as coverage for Page');
      assert.deepStrictEqual(result.missingCards, []);
    });

    it('recognizes epithet as coverage', () => {
      const text = 'The Dominion card shows mastery over your domain.';
      const cardsInfo = [{ card: 'Two of Wands', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'thoth-a1');
      assert.strictEqual(result.coverage, 1, 'Dominion should count as coverage for Two of Wands');
    });

    it('recognizes Thoth Major alias (The Magus)', () => {
      const text = 'The Magus brings transformative power to this reading.';
      const cardsInfo = [{ card: 'The Magician', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'thoth-a1');
      assert.strictEqual(result.coverage, 1, 'The Magus should count as coverage for The Magician');
    });

    it('recognizes Disks as coverage for Pentacles', () => {
      const text = 'The Three of Disks represents collaborative work.';
      const cardsInfo = [{ card: 'Three of Pentacles', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'thoth-a1');
      assert.strictEqual(result.coverage, 1, 'Three of Disks should count for Three of Pentacles');
    });

    it('recognizes numeric shorthand with Thoth suit aliases', () => {
      const text = 'The **4 of Disks** shows protective boundaries.';
      const cardsInfo = [{ card: 'Four of Pentacles', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'thoth-a1');
      assert.strictEqual(result.coverage, 1, '4 of Disks should count for Four of Pentacles');
    });

    it('uses canonicalName when deck-specific labels are provided', () => {
      const text = 'Justice brings balance back into the situation.';
      const cardsInfo = [{ card: 'Adjustment', canonicalName: 'Justice', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'thoth-a1');
      assert.strictEqual(result.coverage, 1, 'Canonical name should count as coverage');
    });
  });

  describe('Marseille deck', () => {
    it('recognizes Le Mat as coverage for The Fool', () => {
      const text = 'Le Mat begins the journey through the Major Arcana.';
      const cardsInfo = [{ card: 'The Fool', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'marseille-classic');
      assert.strictEqual(result.coverage, 1, 'Le Mat should count as coverage for The Fool');
    });

    it('recognizes Valet as coverage for Page', () => {
      const text = 'The Valet of Epees cuts through confusion.';
      const cardsInfo = [{ card: 'Page of Swords', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'marseille-classic');
      assert.strictEqual(result.coverage, 1, 'Valet of Epees should count for Page of Swords');
    });

    it('recognizes roman shorthand with Marseille suit aliases', () => {
      const text = 'The **IV of Coins** highlights conservation.';
      const cardsInfo = [{ card: 'Four of Pentacles', position: 'Present' }];

      const result = analyzeCardCoverage(text, cardsInfo, 'marseille-classic');
      assert.strictEqual(result.coverage, 1, 'IV of Coins should count for Four of Pentacles');
    });
  });
});

// =============================================================================
// detectHallucinatedCards tests
// =============================================================================

describe('detectHallucinatedCards', () => {
  it('excludes clear absence, comparison, hypothetical and reported quotation mentions', () => {
    const cards = [{ card: 'Temperance' }];
    for (const text of [
      'The Moon card and The Sun card are not drawn here.',
      'Unlike The Moon card, this is a quieter reflection.',
      'If you drew The Moon card, you could reflect.',
      'You wrote, “The Moon appears in your spread.”'
    ]) {
      assert.deepStrictEqual(detectHallucinatedCards(text, cards), [], text);
    }
  });

  it('tracks affirmative undrawn claims separately from uncertain mentions', () => {
    const result = buildNarrativeMetrics('The Moon appears in your spread. The Tower suggests reflection.', [{ card: 'Temperance' }]);
    assert.deepStrictEqual(result.undrawnCardAssertions, ['The Moon']);
    assert.deepStrictEqual(result.hallucinatedCards, ['The Tower']);
  });

  it('does not grant ordinary vocabulary card context from a different occurrence', () => {
    assert.deepStrictEqual(detectHallucinatedCards('Justice card is absent here; a sense of justice can guide you.', []), []);
  });
  describe('RWS deck (default)', () => {
    it('detects hallucinated cards not in spread', () => {
      // Use full card names - "The Tower" not just "Tower"
      const text = '**The Tower** brings sudden change, while **The Star** offers hope.';
      const cardsInfo = [{ card: 'The Star', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'rws-1909');
      assert.ok(result.includes('The Tower'), 'The Tower should be detected as hallucinated');
      assert.ok(!result.includes('The Star'), 'The Star should not be hallucinated (it is in spread)');
    });

    it('does not flag cards that are in the spread', () => {
      const text = 'The **Page of Cups** and **The Fool** appear together.';
      const cardsInfo = [
        { card: 'Page of Cups', position: 'Present' },
        { card: 'The Fool', position: 'Future' }
      ];

      const result = detectHallucinatedCards(text, cardsInfo, 'rws-1909');
      assert.deepStrictEqual(result, []);
    });

    it('flags shorthand mentions as hallucinations when absent', () => {
      const text = 'The **IV of Cups** signals withdrawal.';
      const cardsInfo = [{ card: 'The Fool', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'rws-1909');
      assert.ok(result.includes('Four of Cups'), 'IV of Cups should map to Four of Cups');
    });

    it('does not flag misspelled drawn cards as hallucinations', () => {
      const text = '**The Hie Priestess** guides intuition.';
      const cardsInfo = [{ card: 'The High Priestess', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'rws-1909');
      assert.deepStrictEqual(result, []);
    });

    it('flags misspelled hallucinated cards', () => {
      const text = '**The Empresss** signals a surge of creative abundance.';
      const cardsInfo = [{ card: 'The Fool', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'rws-1909');
      assert.ok(result.includes('The Empress'), 'Misspelled Empress should be flagged');
    });
  });

  describe('ambiguous misspelled references', () => {
    it('does not interpret ordinary object phrases as misspelled card names', () => {
      const text = 'That pair of cups works as a brief for your question. Pair of cups imagery suggests receiving and grounding.';
      for (const deckStyle of ['rws-1909', 'thoth-a1', 'marseille-classic']) {
        assert.deepStrictEqual(detectHallucinatedCards(text, [], deckStyle), [], deckStyle);
        const coverage = analyzeCardCoverage(text, [{ card: 'Page of Cups' }], deckStyle);
        assert.strictEqual(coverage.coverage, 0, deckStyle);
      }
    });

    it('keeps elemental and ordinary rank-like phrases out of coverage and undrawn-card claims', () => {
      const cases = [
        ['The Air of Swords is good at making distinctions.', 'Ace of Swords'],
        ['The Fire of Wands', 'Five of Wands'],
        ['**Water of Cups**', 'Page of Cups'],
        ['### Earth of Pentacles', 'Eight of Pentacles'],
        ['Pair of Cups', 'Page of Cups'],
        ['**Pair of Cups**', 'Page of Cups'],
        ['Sea of Cups', 'Six of Cups'],
        ['Web of Wands', 'Ten of Wands'],
        ['The Light of Swords', 'Eight of Swords'],
        ['The Weight of Swords', 'Eight of Swords'],
        ['All of Cups', 'Ace of Cups'],
        ['One of Cups', 'Ace of Cups']
      ];
      for (const deck of ['rws-1909', 'thoth-a1', 'marseille-classic']) {
        for (const [phrase, card] of cases) {
          assert.deepStrictEqual(detectHallucinatedCards(phrase, [], deck), [], phrase);
          assert.equal(analyzeCardCoverage(phrase, [{ card }], deck).coverage, 0, phrase);
        }
      }
      assert.deepStrictEqual(detectHallucinatedCards('The Air of Swords contrasts with the Ace of Swords.', []), ['Ace of Swords']);
    });

    it('keeps distinct written ranks and shorthand from satisfying a different drawn card', () => {
      for (const [phrase, card] of [['Nine of Cups', 'Five of Cups'], ['IV of Wands', 'V of Wands'], ['10 of Cups', 'Ace of Cups']]) {
        assert.equal(analyzeCardCoverage(phrase, [{ card }]).coverage, 0, phrase);
      }
    });

    it('retains minor-card typo detection with valid ranks or explicit card context', () => {
      for (const text of ['page of cupps', 'Page of Cupps', '**"Page of Cupps"**', 'Pgae of Cups', '**pgae of cups**', 'pgae of cups card']) {
        assert.deepStrictEqual(detectHallucinatedCards(text, []), ['Page of Cups'], text);
        assert.strictEqual(analyzeCardCoverage(text, [{ card: 'Page of Cups' }]).coverage, 1, text);
      }
      assert.equal(analyzeCardCoverage('**"IV of Wnads"**', [{ card: 'Four of Wands' }]).coverage, 1);
      assert.deepStrictEqual(detectHallucinatedCards('**"IV of Wnads"**', []), ['Four of Wands']);
      assert.deepStrictEqual(detectHallucinatedCards('prince of cupss', [], 'thoth-a1'), ['Knight of Cups']);
      assert.deepStrictEqual(detectHallucinatedCards('valet of coupess', [], 'marseille-classic'), ['Page of Cups']);
    });

    for (const deckStyle of ['rws-1909', 'thoth-a1', 'marseille-classic']) {
      it(`flags bold misspelled undrawn cards in ${deckStyle}`, () => {
        const metrics = buildNarrativeMetrics(
          '**Justce** and **Temperence** offer balance, while **The Mooon** invites reflection.',
          [{ card: 'The Fool', position: 'Present' }],
          deckStyle
        );

        assert.deepStrictEqual(metrics.hallucinatedCards, ['Justice', 'Temperance', 'The Moon']);
      });
    }

    it('uses position context around the observed misspelling', () => {
      const text = 'Present: Justce. Outcome: Temperence. The Mooon card invites reflection.';

      const metrics = buildNarrativeMetrics(text, []);
      assert.deepStrictEqual(metrics.hallucinatedCards, ['The Moon']);
      assert.deepStrictEqual(metrics.undrawnCardAssertions.sort(), ['Justice', 'Temperance']);
    });

    it('keeps misspelled astronomical prose outside the card context check', () => {
      const text = 'The Moon is full tonight. The Mooon\'s Pisces transit colors the atmosphere.';

      assert.deepStrictEqual(detectHallucinatedCards(text, []), []);
    });

    it('does not flag ambiguous misspellings of drawn cards', () => {
      const text = '**Justce**, **Temperence**, and **The Mooon** appear together.';
      const cardsInfo = ['Justice', 'Temperance', 'The Moon'].map((card) => ({ card }));

      assert.deepStrictEqual(detectHallucinatedCards(text, cardsInfo), []);
    });

    it('reports a canonical card once when exact and misspelled references coexist', () => {
      assert.deepStrictEqual(detectHallucinatedCards('**Justce** and **Justice**.', []), ['Justice']);
    });
  });

  describe('Thoth deck alias handling', () => {
    it('maps the reordered Strength and Justice aliases to their canonical identities', () => {
      assert.deepStrictEqual(
        detectHallucinatedCards('The **Adjustment** card and **Lust** appear.', [], 'thoth-a1').sort(),
        ['Justice', 'Strength']
      );
      assert.deepStrictEqual(detectHallucinatedCards('**Adjustment** appears.', [{ card: 'Justice', canonicalName: 'Justice' }], 'thoth-a1'), []);
      assert.deepStrictEqual(detectHallucinatedCards('**Lust** appears.', [{ card: 'Strength', canonicalName: 'Strength' }], 'thoth-a1'), []);
      assert.deepStrictEqual(detectHallucinatedCards('**Justice** appears.', [{ card: 'Adjustment' }], 'thoth-a1'), []);
      assert.deepStrictEqual(detectHallucinatedCards('**Strength** appears.', [{ card: 'Lust' }], 'thoth-a1'), []);
    });

    it('does not count common Thoth Major vocabulary as an undrawn card', () => {
      const text = 'Weather that favors refinement and adjustment over brand-new starts. Art, lust, and fortune can be ordinary subjects.';
      assert.deepStrictEqual(detectHallucinatedCards(text, [], 'thoth-a1'), []);
    });

    it('continues to report explicit undrawn Thoth Major aliases', () => {
      const text = 'The Adjustment card, **Lust**, Art reversed, and Fortune upright appear.';
      assert.deepStrictEqual(detectHallucinatedCards(text, [], 'thoth-a1').sort(), ['Justice', 'Strength', 'Temperance', 'Wheel of Fortune']);
    });

    it('recognizes explicit Thoth Major headings including a misspelled alias', () => {
      const text = '### Adjustmnt — Advice\nBalance the choices.\n\n### Lust\nAcknowledge courage.\n\n### Art — Outcome\nBlend patiently.';
      assert.deepStrictEqual(detectHallucinatedCards(text, [], 'thoth-a1').sort(), ['Justice', 'Strength', 'Temperance']);
      const drawn = ['Justice', 'Strength', 'Temperance'].map((canonicalName) => ({ card: canonicalName, canonicalName }));
      assert.deepStrictEqual(detectHallucinatedCards(text, drawn, 'thoth-a1'), []);
    });

    it('does not flag Princess when Page is in spread', () => {
      const text = 'The **Princess of Cups** brings emotional intuition.';
      const cardsInfo = [{ card: 'Page of Cups', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'thoth-a1');
      assert.deepStrictEqual(result, [], 'Princess of Cups should not be hallucinated when Page of Cups is drawn');
    });

    it('does not flag epithet when pip is in spread', () => {
      const text = 'The **Dominion** card shows mastery.';
      const cardsInfo = [{ card: 'Two of Wands', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'thoth-a1');
      assert.deepStrictEqual(result, [], 'Dominion should not be hallucinated when Two of Wands is drawn');
    });

    it('does not flag Thoth Major alias when RWS Major is drawn', () => {
      const text = 'The **Magus** channels transformative energy.';
      const cardsInfo = [{ card: 'The Magician', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'thoth-a1');
      assert.deepStrictEqual(result, [], 'The Magus should not be hallucinated when The Magician is drawn');
    });

    it('flags Princess as hallucinated when Page is NOT in spread', () => {
      const text = 'The **Princess of Cups** and the **Princess of Wands** appear.';
      const cardsInfo = [{ card: 'The Fool', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'thoth-a1');
      assert.ok(result.includes('Page of Cups'), 'Page of Cups (canonical) should be flagged');
      assert.ok(result.includes('Page of Wands'), 'Page of Wands (canonical) should be flagged');
    });
  });

  describe('Thoth epithet ambiguity', () => {
    it('does not flag epithets used as common words (no card context)', () => {
      const text = 'Practice love and abundance in your daily life.';
      const cardsInfo = [{ card: 'The Fool', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'thoth-a1');
      assert.deepStrictEqual(result, [], 'Common words should not trigger false positives');
    });

    it('flags epithet when used with explicit card context', () => {
      const text = 'The **Love** card speaks of deep emotional bonds.';
      const cardsInfo = [{ card: 'The Fool', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'thoth-a1');
      assert.ok(result.includes('Two of Cups'), 'Two of Cups (canonical for Love) should be flagged');
    });
  });

  describe('Marseille deck alias handling', () => {
    it('does not flag Le Mat when The Fool is in spread', () => {
      const text = 'Le Mat begins the journey anew.';
      const cardsInfo = [{ card: 'The Fool', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'marseille-classic');
      assert.deepStrictEqual(result, [], 'Le Mat should not be hallucinated when The Fool is drawn');
    });

    it('does not flag Valet when Page is in spread', () => {
      const text = 'The **Valet of Epees** cuts through illusion.';
      const cardsInfo = [{ card: 'Page of Swords', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'marseille-classic');
      assert.deepStrictEqual(result, [], 'Valet of Epees should not be hallucinated when Page of Swords is drawn');
    });
  });

  describe('cross-deck consistency', () => {
    it('RWS deck does not recognize Thoth aliases as valid', () => {
      // When using RWS deck, Princess of Cups should be hallucinated even if Page of Cups is drawn
      // because RWS readings shouldn't use Thoth terminology
      const text = 'The **Princess of Cups** brings intuition.';
      const cardsInfo = [{ card: 'Page of Cups', position: 'Present' }];

      const result = detectHallucinatedCards(text, cardsInfo, 'rws-1909');
      // Princess of Cups is not in the RWS pattern set, so it won't be detected as a card at all
      // This is correct behavior - RWS readings shouldn't mention Princess
      assert.ok(!result.includes('Princess of Cups'), 'Princess is not an RWS card name');
    });
  });
});

// =============================================================================
// buildDeckAwarePatterns tests
// =============================================================================

describe('buildDeckAwarePatterns', () => {
  it('caches patterns per deck style', () => {
    const patterns1 = buildDeckAwarePatterns('thoth-a1');
    const patterns2 = buildDeckAwarePatterns('thoth-a1');
    assert.strictEqual(patterns1, patterns2, 'Should return cached patterns');
  });

  it('returns different patterns for different deck styles', () => {
    const rwsPatterns = buildDeckAwarePatterns('rws-1909');
    const thothPatterns = buildDeckAwarePatterns('thoth-a1');
    assert.notStrictEqual(rwsPatterns.length, thothPatterns.length,
      'Thoth should have more patterns due to aliases');
  });

  it('marks epithets correctly', () => {
    const patterns = buildDeckAwarePatterns('thoth-a1');
    const dominion = patterns.find(p => p.name === 'Dominion');
    assert.ok(dominion, 'Should have Dominion pattern');
    assert.strictEqual(dominion.isEpithet, true, 'Dominion should be marked as epithet');
    assert.strictEqual(dominion.canonical, 'Two of Wands', 'Should map to canonical name');
  });
});

// =============================================================================
// AMBIGUOUS_THOTH_EPITHETS tests
// =============================================================================

describe('AMBIGUOUS_THOTH_EPITHETS', () => {
  it('contains common-word epithets', () => {
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.has('love'), 'Should contain love');
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.has('peace'), 'Should contain peace');
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.has('victory'), 'Should contain victory');
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.has('power'), 'Should contain power');
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.has('wealth'), 'Should contain wealth');
  });

  it('contains less-common but still ambiguous epithets', () => {
    // Some epithets are less common as words but still prone to false positives
    // because they might appear in advice or metaphorical language
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.has('dominion'), 'Dominion could appear in context of control/power');
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.has('oppression'), 'Oppression is used metaphorically');
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.has('sorrow'), 'Sorrow is common in emotional readings');
  });

  it('set size covers common-word epithets', () => {
    // We expect a reasonable number of epithets to be marked as ambiguous
    // There are 40 pip epithets total, and most are common words
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.size >= 20, 'Should have at least 20 ambiguous epithets');
    assert.ok(AMBIGUOUS_THOTH_EPITHETS.size <= 40, 'Should not exceed total pip count');
  });
});

describe('buildNarrativeMetrics', () => {
  it('does not treat astrological Moon context as an undrawn tarot card', () => {
    const cardsInfo = [
      {
        card: 'The Star',
        orientation: 'Upright',
        position: 'Guidance',
        meaning: 'hope and renewal'
      }
    ];

    const astrological = buildNarrativeMetrics(
      '### Guidance\n\n**The Star** offers renewal while The Moon\'s Pisces transit colors the atmosphere.',
      cardsInfo,
      'thoth-a1'
    );
    assert.ok(!astrological.hallucinatedCards.includes('The Moon'));

    const explicitCard = buildNarrativeMetrics(
      '### Guidance\n\n**The Star** offers renewal, while **The Moon** appears as a second tarot card.',
      cardsInfo,
      'thoth-a1'
    );
    assert.ok(explicitCard.undrawnCardAssertions.includes('The Moon'));
  });

  it('ignores reflections when detecting hallucinated cards', () => {
    const reading = [
      '### Opening',
      'The Sun shows up as a clear anchor.',
      '',
      '### Your Reflections',
      'I keep thinking about The Tower and The Moon.',
      '',
      '### Guidance',
      'Stay grounded and move forward.'
    ].join('\n');
    const cardsInfo = [
      {
        card: 'The Sun',
        orientation: 'Upright',
        position: 'Present',
        meaning: 'joy and clarity'
      }
    ];

    const metrics = buildNarrativeMetrics(reading, cardsInfo, 'rws-1909');
    assert.ok(!metrics.hallucinatedCards.includes('The Tower'));
    assert.ok(!metrics.hallucinatedCards.includes('The Moon'));
  });
});

// =============================================================================
// persistReadingMetrics tests
// =============================================================================

describe('persistReadingMetrics', () => {
  it('persists backend error details and quality issues', async () => {
    const mockDB = new MockDB();
    const payload = {
      requestId: 'metrics-test',
      spreadKey: 'threeCard',
      deckStyle: 'rws-1909',
      provider: 'openai-native',
      narrative: { cardCoverage: 0.4 },
      backendErrors: [
        {
          backend: 'openai-native',
          error: 'Narrative failed quality checks',
          qualityIssues: ['low card coverage']
        }
      ]
    };

    await persistReadingMetrics({ DB: mockDB, METRICS_STORAGE_MODE: 'full' }, payload);

    const query = mockDB.getLastQuery();
    const payloadBinding = query.bindings.find(binding => typeof binding === 'string' && binding.startsWith('{'));
    const storedPayload = JSON.parse(payloadBinding);

    assert.deepStrictEqual(storedPayload.backendErrors, payload.backendErrors);
    assert.deepStrictEqual(storedPayload.backendErrors[0].qualityIssues, ['low card coverage']);
  });

  it('redacts payload fields by default', async () => {
    const mockDB = new MockDB();
    const payload = {
      requestId: 'metrics-redact-test',
      spreadKey: 'threeCard',
      deckStyle: 'rws-1909',
      provider: 'openai-native',
      promptEngineering: { system: 'secret', user: 'secret' },
      backendErrors: [{ backend: 'openai-native', error: 'Nope' }],
      narrative: { cardCoverage: 0.9 }
    };

    await persistReadingMetrics({ DB: mockDB }, payload);

    const query = mockDB.getLastQuery();
    const payloadBinding = query.bindings.find(binding => typeof binding === 'string' && binding.startsWith('{'));
    const storedPayload = JSON.parse(payloadBinding);

    assert.ok(!('promptEngineering' in storedPayload), 'promptEngineering should be stripped in redacted mode');
    assert.ok(!('backendErrors' in storedPayload), 'backendErrors should be stripped in redacted mode');
    assert.ok(storedPayload.narrative, 'narrative metrics should be preserved');
  });

  it('preserves storage-safe prompt engineering payloads in redacted mode', async () => {
    const mockDB = new MockDB();
    const payload = {
      requestId: 'metrics-redacted-prompts-test',
      spreadKey: 'single',
      deckStyle: 'rws-1909',
      provider: 'openai-native',
      promptEngineering: {
        hashes: { combined: 'abc123', system: 'sys', user: 'usr', response: 'rsp' },
        redacted: {
          systemPrompt: 'System prompt',
          userPrompt: '**Question**: [USER_QUESTION_REDACTED]',
          response: 'Hello [NAME].'
        },
        privacy: { userContentStripped: true, piiRedacted: true }
      }
    };

    await persistReadingMetrics({ DB: mockDB }, payload);

    const query = mockDB.getLastQuery();
    const payloadBinding = query.bindings.find(binding => typeof binding === 'string' && binding.startsWith('{'));
    const storedPayload = JSON.parse(payloadBinding);

    assert.equal(storedPayload.promptEngineering.hashes.combined, 'abc123');
    assert.equal(storedPayload.promptEngineering.redacted.userPrompt, '**Question**: [USER_QUESTION_REDACTED]');
    assert.ok(!storedPayload.promptEngineering.redacted.response.includes('Alex'));
  });
});
