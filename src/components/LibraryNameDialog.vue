<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { Input as AInput, Modal as AModal } from 'ant-design-vue'
import { Check } from 'lucide-vue-next'
import { TAG_COLORS } from '../library/view'

export interface NameDialog {
  title: string
  label: string
  name: string
  limit: number
  /** Present for tags only. */
  color?: string
  save: (name: string, color: string) => Promise<unknown>
}
const props = defineProps<{ dialog?: NameDialog; formatError: (cause: unknown) => string }>()
const emit = defineEmits<{ close: [] }>()
const name = ref('')
const color = ref('')
const error = ref('')
const busy = ref(false)
const input = ref<{ focus: () => void; select: () => void }>()

watch(
  () => props.dialog,
  async dialog => {
    if (!dialog) return
    name.value = dialog.name
    color.value = dialog.color || ''
    error.value = ''
    await nextTick()
    setTimeout(() => {
      input.value?.focus()
      input.value?.select()
    }, 50)
  },
)
async function save() {
  if (busy.value || !props.dialog) return
  if (!name.value.trim()) {
    error.value = `请输入${props.dialog.label}`
    return
  }
  busy.value = true
  error.value = ''
  try {
    await props.dialog.save(name.value, color.value)
    emit('close')
  } catch (cause) {
    error.value = props.formatError(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AModal
    :open="!!dialog"
    :title="dialog?.title"
    :width="420"
    ok-text="保存"
    cancel-text="取消"
    :confirm-loading="busy"
    @ok="save"
    @cancel="emit('close')"
  >
    <template v-if="dialog">
      <label class="field"
        >{{ dialog.label }}
        <AInput
          ref="input"
          v-model:value="name"
          :maxlength="dialog.limit"
          :status="error ? 'error' : ''"
          @press-enter="save"
        />
      </label>
      <div v-if="dialog.color" class="colors" role="group" aria-label="标签颜色">
        <button
          v-for="value in TAG_COLORS"
          :key="value"
          type="button"
          :style="{ background: value }"
          :aria-label="`颜色 ${value}`"
          :aria-pressed="color === value"
          @click="color = value"
        >
          <Check v-if="color === value" :size="14" />
        </button>
        <label class="custom">自定义<input v-model="color" type="color" aria-label="自定义标签颜色" /></label>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </template>
  </AModal>
</template>

<style scoped>
.field {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 8px;
}
.colors {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
}
.colors button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 25px;
  height: 25px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  color: #fff;
}
.custom {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  white-space: nowrap;
  color: #625b6f;
  font-size: 12px;
}
.custom input {
  width: 30px;
  height: 24px;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}
.error {
  margin: 10px 0 0;
  color: #b93f46;
  font-size: 12px;
}
</style>
