<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, FileText, ImageOff, Star } from 'lucide-vue-next'
import { dimensions, fileSize, thumbnailUrl } from '../library/view'
import type { LibraryItem, LibraryTag } from '../shared'

const props = defineProps<{ item: LibraryItem; tags: LibraryTag[]; groupName?: string; selected: boolean }>()
const emit = defineEmits<{ toggle: []; favorite: [] }>()
const failed = ref(false)
const source = computed(() => thumbnailUrl(props.item))
const itemTags = computed(() => props.tags.filter(tag => props.item.tagIds.includes(tag.id)))
const time = computed(() =>
  new Date(props.item.updatedAt).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }),
)
watch(source, () => (failed.value = false))
</script>

<template>
  <article class="row" :class="{ selected }" :data-item-id="item.id" :title="item.title">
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
    <div class="thumbnail">
      <component :is="item.kind === 'pdf' ? FileText : ImageOff" v-if="failed" :size="17" />
      <img v-else :src="source" alt="" loading="lazy" decoding="async" draggable="false" @error="failed = true" />
    </div>
    <div class="name">
      <strong>{{ item.title }}</strong><small v-if="item.edited">已编辑</small>
    </div>
    <div class="tags">
      <span v-for="tag in itemTags" :key="tag.id"><i :style="{ background: tag.color }"></i>{{ tag.name }}</span>
    </div>
    <span class="group">{{ groupName }}</span>
    <span class="dimensions">{{ dimensions(item) }}</span>
    <span class="size">{{ fileSize(item.bytes) }}</span>
    <time>{{ time }}</time>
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
      <Star :size="15" :fill="item.favorite ? 'currentColor' : 'none'" />
    </button>
  </article>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns:
    20px 58px minmax(120px, 2.4fr) minmax(0, 1.3fr) minmax(0, 0.8fr)
    92px 62px 122px 26px;
  align-items: center;
  gap: 12px;
  height: 52px;
  padding: 0 8px;
  border-bottom: 1px solid #f0edf4;
  color: #6f687b;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  content-visibility: auto;
  contain-intrinsic-size: auto 52px;
  transition: background 0.15s;
}
.row:hover {
  background: #f6f4fa;
}
.row.selected {
  background: #f0ecfb;
}
.row:focus-visible {
  outline: 2px solid #9d86e2;
  outline-offset: -2px;
}
.row > * {
  min-width: 0;
}
.thumbnail {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 58px;
  height: 38px;
  overflow: hidden;
  border: 1px solid #e9e5ef;
  border-radius: 5px;
  background: #f3f1f6;
  color: #8a8296;
}
.thumbnail img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.name {
  display: flex;
  align-items: center;
  gap: 8px;
}
.name strong {
  overflow: hidden;
  color: #2b2933;
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.name small {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 4px;
  background: #ece7f7;
  color: #5b43b4;
  font-size: 11px;
}
.tags {
  display: flex;
  gap: 9px;
  overflow: hidden;
  color: #565063;
  white-space: nowrap;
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
.group {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.size,
time {
  text-align: right;
  white-space: nowrap;
}
.row button {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: #7a7386;
}
.row .check {
  width: 20px;
  height: 20px;
  border: 1px solid #cfc7dc;
  border-radius: 5px;
  background: #fff;
}
.check svg {
  opacity: 0;
}
.check:hover svg {
  opacity: 0.5;
}
.row.selected .check {
  border-color: #7860d2;
  background: #7860d2;
  color: #fff;
}
.row.selected .check svg {
  opacity: 1;
}
.row .star {
  width: 26px;
  height: 26px;
  opacity: 0;
}
.row:hover .star,
.row:focus-within .star,
.row .star.active {
  opacity: 1;
}
.row .star.active {
  color: #b97c08;
}
@media (max-width: 1080px) {
  .row {
    grid-template-columns: 20px 58px minmax(110px, 1.8fr) minmax(0, 1fr) 82px 122px 26px;
  }
  .group,
  .size {
    display: none;
  }
}
@media (max-width: 820px) {
  .row {
    grid-template-columns: 20px 52px minmax(100px, 1fr) 108px 26px;
    gap: 8px;
  }
  .thumbnail {
    width: 52px;
    height: 34px;
  }
  .tags,
  .dimensions {
    display: none;
  }
}
</style>
