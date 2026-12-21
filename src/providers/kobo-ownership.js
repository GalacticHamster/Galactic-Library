/* Pure evidence rules; shared by the card parser and central storage validation. */
(function attachKoboOwnership(global) {
  const classify = card => {
    const type=typeof card?.ownershipType==='string'?card.ownershipType.trim().toLowerCase():'';
    const labels=(Array.isArray(card?.ownershipLabels)?card.ownershipLabels:[]).filter(value=>typeof value==='string').map(value=>value.replace(/\s+/gu,' ').trim());
    const purchaseAttribute=card?.isPurchased===true || ['purchase','purchased'].includes(type);
    const purchaseLabel=labels.some(value=>/^(?:purchased|bought)(?:\s+on\s+.+)?$/iu.test(value));
    const subscription=card?.isKoboPlus===true || ['kobo-plus','koboplus','subscription'].includes(type)
      || labels.some(value=>/^(?:(?:read|listen) with kobo plus|added (?:with|through|via) kobo plus|kobo plus subscription)$/iu.test(value));
    const temporary=['borrowed','rental'].includes(type)?type:labels.some(value=>/^borrowed(?:\s+(?:on|until)\s+.+)?$/iu.test(value))?'borrowed':labels.some(value=>/^rented(?:\s+(?:on|until)\s+.+)?$/iu.test(value))?'rental':'';
    const freeClaim=type==='free-claim'||labels.some(value=>/^claimed for free$/iu.test(value));
    if((purchaseAttribute||purchaseLabel||freeClaim)&&(subscription||temporary||card?.isPurchased===false&&!freeClaim))return {ownership:'unknown',ownershipBasis:'conflicting-evidence'};
    if(subscription)return {ownership:'subscription',ownershipBasis:'kobo-plus-subscription'};
    if(temporary)return {ownership:temporary,ownershipBasis:temporary};
    if(purchaseAttribute||purchaseLabel)return {ownership:'owned',ownershipBasis:purchaseAttribute?'purchase-attribute':'purchase-label'};
    if(freeClaim)return {ownership:'owned',ownershipBasis:'free-claim'};
    if(card?.isPurchased===false)return {ownership:'unknown',ownershipBasis:'not-purchased'};
    if(type==='free'||labels.some(value=>/^free$/iu.test(value)))return {ownership:'unknown',ownershipBasis:'free-availability'};
    // Presumption of Ownership (Phase 2C): explicit Kobo Plus availability alone
    // is not purchase evidence; verified personal library membership without
    // affirmative non-ownership evidence defaults to Owned.
    if(labels.some(value=>/^kobo plus$/iu.test(value)))return {ownership:'unknown',ownershipBasis:'kobo-plus-availability'};
    return {ownership:'owned',ownershipBasis:'library-presence-only'};
  };
  function fromMetadata(ownership,metadata) {
    if(metadata?.ownershipBasis==='kobo-plus-subscription')return 'subscription';
    if(['borrowed','rental'].includes(metadata?.ownershipBasis))return metadata.ownershipBasis;
    if(['purchase-attribute','purchase-label'].includes(metadata?.ownershipBasis))return ownership==='owned'?'owned':'unknown';
    if(metadata?.ownershipBasis==='free-claim')return ['owned','claimed','permanently_claimed'].includes(ownership)?'owned':'unknown';
    if(metadata?.ownershipBasis==='library-presence-only')return ['returned','revoked','expired'].includes(ownership)?ownership:'owned';
    if(['kobo-plus-availability','not-purchased','free-availability','conflicting-evidence'].includes(metadata?.ownershipBasis))return 'unknown';
    return ownership;
  }
  global.GalacticKoboOwnership={classify,fromMetadata};
}(globalThis));
