// Read a visible title only. Never inspect message bubbles, page state,
// storage, network traffic, accessibility metadata or non-visible text.
function visibleCandidate(header) {
  if (!header?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return ''
  if (header.querySelector('[data-icon*="group"],[data-testid*="group"],[data-testid*="participant"]')) return ''
  const titles=header.querySelectorAll('span[title]')
  const visible=Array.from(titles).filter(node=>node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))
  if (visible.length!==1) return ''
  const node=visible[0]
  if (node.offsetWidth&&node.scrollWidth>node.offsetWidth+1) return ''
  const normalize=value=>value.replace(/[\u200e\u200f ().\u00a0-]/g,'')
  const phone=normalize(node.innerText)
  if (!/^\+[1-9]\d{6,14}$/.test(phone)||normalize(node.title)!==phone) return ''
  // A numeric group name must never substitute for a peer. Require additional
  // evidence of a contact. Unknown versions of the site fall back to search.
  if (!header.querySelector('[data-icon="default-user"],[data-testid="default-user"],[data-testid="conversation-info-header-phone"],[data-testid="contact-info-header"],a[href^="tel:"]')) return ''
  return phone
}
