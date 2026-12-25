<template>
  <footer class="site-footer">
    <a href="https://github.com/akuchin/ai-factory">Source code</a>
    <a href="https://github.com/akuchin/ai-factory/blob/master/SECURITY.md">Security</a>
  </footer>
</template>

<style scoped>
.site-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 28px;
  padding: 28px 0 40px;
  font-size: 15px;
  color: var(--vp-c-text-3);
}

.site-footer a {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.site-footer a:hover {
  color: var(--vp-c-brand-2);
}
</style>
