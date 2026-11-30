<template>
  <a class="author-badge" href="https://github.com/akuchin" target="_blank" rel="noopener">
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />
    </svg>
    <span>akuchin</span>
  </a>
</template>

<style scoped>
.author-badge {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 30;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  height: 44px;
  padding: 0 18px 0 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: color-mix(in srgb, var(--vp-c-bg) 88%, transparent);
  backdrop-filter: blur(8px);
  color: var(--vp-c-text-2);
  font-family: var(--vp-font-family-mono);
  font-size: 15px;
  letter-spacing: 0.02em;
  text-decoration: none;
  transition:
    color 0.15s,
    border-color 0.15s;
}

.author-badge svg {
  color: var(--vp-c-text-3);
  transition: color 0.15s;
}

.author-badge:hover {
  color: var(--vp-c-text-1);
  border-color: var(--vp-c-border);
}

.author-badge:hover svg {
  color: var(--vp-c-brand-1);
}

@media (max-width: 640px) {
  .author-badge {
    right: 12px;
    bottom: 12px;
    height: 36px;
    padding: 0 14px 0 12px;
    font-size: 13px;
  }
}
</style>
