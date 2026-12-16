import type { Frame } from '../../../shared/types'
import type { Tool } from '../../lib/tools'
import type { framePress } from './framePress'
import type { useFrameDrag } from './useFrameDrag'

export interface FrameLayerProps {
  frame: Frame
  drag: ReturnType<typeof useFrameDrag>
  startDrag: ReturnType<typeof framePress>
  tool: Tool
  selected: boolean
  editing: boolean
  streaming: boolean
}
