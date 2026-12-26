<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 34 })
</script>
<template>
  <svg :width="size" :height="size" viewBox="0 0 40 40" fill="none" aria-hidden="true">
    <rect width="40" height="40" rx="11.13" fill="#7860D2" />
    <g fill="white">
      <circle cx="20" cy="12.97" r="6.33" />
      <circle cx="26.69" cy="17.83" r="6.33" />
      <circle cx="24.13" cy="25.69" r="6.33" />
      <circle cx="15.87" cy="25.69" r="6.33" />
      <circle cx="13.31" cy="17.83" r="6.33" />
    </g>
    <circle cx="20" cy="20" r="3.75" fill="#C5B6F4" />
  </svg>
</template>
