import React, { useEffect, useState } from 'react';
import { Card, CardDetails, CardLinkRelationType } from '../../types.js';
import { Link2, Plus, Unlink } from 'lucide-react';
import { CardSearch } from '../CardSearch.js';
import { CARD_LINK_BADGE_CLASSES, CARD_LINK_RELATION_LABELS } from '../../utils/card-helpers.js';

interface CardRelationModalProps {
  cardDetails: CardDetails;
  allCards: Card[];
  onOpenCard: (cardId: string) => void;
  onLinkCard: (targetCardId: string, relationType: CardLinkRelationType) => Promise<unknown>;
  /** Creates a card with this title and links it with the relation; resolves true on success. */
  onCreateLinkedCard: (title: string, relationType: CardLinkRelationType) => Promise<boolean>;
  onUnlinkCard: (linkId: string, targetTitle: string) => Promise<unknown>;
}

export const CardRelationSection: React.FC<CardRelationModalProps> = ({
  cardDetails,
  allCards,
  onOpenCard,
  onLinkCard,
  onCreateLinkedCard,
  onUnlinkCard,
}) => {
  const [relationType, setRelationType] = useState<CardLinkRelationType>(() => defaultRelationType(cardDetails));
  const [isCreating, setIsCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // The drawer keeps this section mounted while you move between cards, so
  // reset the form to the new card's default.
  useEffect(() => {
    setRelationType(defaultRelationType(cardDetails));
    setIsCreating(false);
    setNewTitle('');
  }, [cardDetails.id, cardDetails.is_epic]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title || isSubmitting) return;
    setIsSubmitting(true);
    try {
      if (await onCreateLinkedCard(title, relationType)) {
        setNewTitle('');
        setIsCreating(false);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div>
      <h4 className="text-xs font-bold muster-text-secondary uppercase mb-3 flex items-center">
        <Link2 className="w-4 h-4 mr-1.5 muster-accent" />
        Linked Cards ({(cardDetails.linked_cards || []).length})
      </h4>

      <div className="space-y-2 mb-3">
        {(cardDetails.linked_cards || []).length > 0 ? (
          (cardDetails.linked_cards || []).map((link) => (
            <div
              key={link.id}
              onClick={() => onOpenCard(link.card.id)}
              className="flex items-center justify-between bg-muster-surface p-2.5 rounded-lg border border-info-500/20 hover:border-info-500/60 hover:bg-muster-surface-hover group cursor-pointer transition-all"
            >
              <div className="flex items-center space-x-2 min-w-0">
                <span className={`muster-badge ${CARD_LINK_BADGE_CLASSES[link.relation_type]} flex-shrink-0`}>
                  {CARD_LINK_RELATION_LABELS[link.relation_type]}
                </span>
                <span className="font-mono text-[10px] muster-text-muted group-hover:text-info-400 flex-shrink-0">
                  {link.card.key}
                </span>
                <span className="text-xs font-sans muster-text-primary group-hover:text-info-300 truncate font-semibold">
                  {link.card.title}
                </span>
                {link.card.archived ? <span className="muster-badge muster-badge-neutral flex-shrink-0">archived</span> : null}
              </div>
              <div className="flex items-center space-x-1.5 flex-shrink-0">
                <span className="muster-badge muster-badge-neutral flex-shrink-0" title="Current lane">
                  {link.card.column_name}
                </span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onUnlinkCard(link.id, link.card.title);
                  }}
                  className="muster-btn muster-btn-icon muster-btn-ghost-danger opacity-0 group-hover:opacity-100 flex-shrink-0"
                  title="Unlink card"
                >
                  <Unlink className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        ) : (
          <p className="text-xs muster-text-muted italic">No linked cards.</p>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-1.5 min-w-0">
        <select
          value={relationType}
          aria-label="Card relation type"
          onChange={(e) => setRelationType(e.target.value as CardLinkRelationType)}
          className="muster-input text-xs py-1 w-full sm:w-36 shrink-0"
        >
          <option value="blocks">Blocks</option>
          <option value="blocked_by">Blocked by</option>
          <option value="relates_to">Relates to</option>
          <option value="duplicates">Duplicates</option>
          <option value="parent_of">Parent of</option>
          <option value="child_of">Child of</option>
        </select>
        {isCreating ? (
          <form onSubmit={handleCreate} className="flex gap-1.5 flex-1 min-w-0">
            <input
              type="text"
              autoFocus
              required
              aria-label="Title of the new linked card"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setIsCreating(false); } }}
              placeholder={relationType === 'parent_of' ? 'Title of the new child card' : 'Title of the new card'}
              className="muster-input text-xs py-1 flex-1 min-w-0"
            />
            <button type="submit" disabled={!newTitle.trim() || isSubmitting} className="muster-btn muster-btn-primary py-1 px-3 flex-shrink-0 text-xs">
              Create
            </button>
            <button type="button" onClick={() => setIsCreating(false)} className="muster-btn muster-btn-ghost py-1 px-2 flex-shrink-0 text-xs">
              Cancel
            </button>
          </form>
        ) : (
          <>
            <CardSearch
              cards={allCards}
              excludeCardId={cardDetails.id}
              placeholder="Search cards to link..."
              onSelectCard={(targetCard) => onLinkCard(targetCard.id, relationType)}
              className="flex-1 min-w-0"
            />
            <button
              type="button"
              onClick={() => setIsCreating(true)}
              className="muster-btn muster-btn-secondary py-1 px-2.5 flex-shrink-0 text-xs"
              title="Create a new card and link it"
            >
              <Plus className="w-3.5 h-3.5 mr-1" /> New card
            </button>
          </>
        )}
      </div>
    </div>
  );
};

/** An epic's links are mostly its child cards; other cards default to a plain relation. */
function defaultRelationType(card: Pick<CardDetails, 'is_epic'>): CardLinkRelationType {
  return card.is_epic ? 'parent_of' : 'relates_to';
}
