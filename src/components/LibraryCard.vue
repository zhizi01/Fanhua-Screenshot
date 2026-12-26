<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, FileText, ImageOff, Star } from 'lucide-vue-next'
import { dimensions, thumbnailUrl } from '../library/view'
import type { LibraryItem, LibraryTag } from '../shared'

const props = defineProps<{ item: LibraryItem; tags: LibraryTag[]; groupName?: string; selected: boolean }>()
const emit = defineEmits<{ toggle: []; favorite: [] }>()
const failed = ref(false)
const source = computed(() => thumbnailUrl(props.item))
const itemTags = computed(() => props.tags.filter(tag => props.item.tagIds.includes(tag.id)))
const time = computed(() =>
  new Date(props.item.updatedAt).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }),
)
watch(source, () => (failed.value = false))
</script>

<template>
  <article class="card" :class="{ selected }" :data-item-id="item.id" :title="item.title">
    <div class="thumbnail">
      <component :is="item.kind === 'pdf' ? FileText : ImageOff" v-if="failed" :size="22" />
      <img
        v-else
        :src="source"
        :alt="item.title"
        loading="lazy"
        decoding="async"
        draggable="false"
        @error="failed = true"
      />
      <button
        type="button"
        class="check"
        tabindex="-1"
        :aria-label="selected ? '取消选择' : '选择'"
        @click.stop="emit('toggle')"
        @dblclick.stop
      >
        <Check :size="13" />
      </button>
      <button
        type="button"
        class="star"
        tabindex="-1"
        :class="{ active: item.favorite }"
        :aria-label="item.favorite ? '取消收藏' : '收藏'"
        :aria-pressed="item.favorite"
        @click.stop="emit('favorite')"
        @dblclick.stop
      >
        <Star :size="14" :fill="item.favorite ? 'currentColor' : 'none'" />
      </button>
      <span v-if="item.edited" class="edited">已编辑</span>
    </div>
    <div class="info">
      <strong>{{ item.title }}</strong>
      <p>
        <span>{{ time }}</span><span>{{ dimensions(item) }}</span
        ><span v-if="groupName" class="group">{{ groupName }}</span>
      </p>
      <div v-if="itemTags.length" class="tags">
        <span v-for="tag in itemTags" :key="tag.id"><i :style="{ background: tag.color }"></i>{{ tag.name }}</span>
      </div>
    </div>
  </article>
</template>

<style scoped>
.card {
  min-width: 0;
  padding: 6px;
  border: 1px solid transparent;
  border-radius: 10px;
  cursor: pointer;
  content-visibility: auto;
  contain-intrinsic-size: auto 220px;
  transition: background 0.15s;
}
.card:hover {
  background: #f6f4fa;
}
.card.selected {
  background: #f0ecfb;
  border-color: #b9a8ec;
}
.card:focus-visible {
  outline: 2px solid #9d86e2;
  outline-offset: 1px;
}
.thumbnail {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  border: 1px solid #e9e5ef;
  border-radius: 7px;
  background: #f3f1f6;
  color: #8a8296;
}
.thumbnail img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.thumbnail button {
  position: absolute;
  top: 7px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid #d9d2e4;
  border-radius: 6px;
  background: #fff;
  color: #6b6279;
  opacity: 0;
}
.card:hover .thumbnail button,
.card:focus-within .thumbnail button,
.card.selected .check,
.star.active {
  opacity: 1;
}
.check {
  left: 7px;
}
.check svg {
  opacity: 0;
}
.check:hover svg {
  opacity: 0.5;
}
.selected .thumbnail .check {
  border-color: #7860d2;
  background: #7860d2;
  color: #fff;
}
.selected .check svg {
  opacity: 1;
}
.star {
  right: 7px;
}
.thumbnail .star.active {
  color: #b97c08;
}
.edited {
  position: absolute;
  left: 7px;
  bottom: 7px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #2b2933cc;
  color: #fff;
  font-size: 11px;
}
.info {
  padding: 8px 3px 3px;
}
.info strong {
  display: block;
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.info p {
  display: flex;
  gap: 9px;
  margin: 3px 0 0;
  overflow: hidden;
  color: #6f687b;
  font-size: 11px;
  white-space: nowrap;
}
.info .group {
  overflow: hidden;
  text-overflow: ellipsis;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 9px;
  margin-top: 6px;
  color: #565063;
  font-size: 11px;
}
.tags span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.tags i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
</style>
