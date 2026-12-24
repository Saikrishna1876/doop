import type { LayerKind, LayerNode } from '../lib/layers'
import { BoxIcon, ComponentIcon, ImageIcon, InstanceIcon, TextIcon, VectorIcon } from './ui/icons'

/** The glyph a layer row and the element panel show for what an element is. */
export function LayerKindIcon({ kind }: { kind: LayerKind }) {
  const size = { width: 14, height: 14 }
  if (kind === 'text') return <TextIcon {...size} />
  if (kind === 'image') return <ImageIcon {...size} />
  if (kind === 'svg') return <VectorIcon {...size} />
  return <BoxIcon {...size} />
}

/** A layer's glyph in a list of layers: a component's mark on its main and instances, else what the element is. */
export function LayerIcon({ node }: { node: Pick<LayerNode, 'kind' | 'component'> }) {
  if (node.component === 'main')
    return <ComponentIcon width={14} height={14} className="text-brand" data-component-icon="main" />
  if (node.component === 'instance')
    return <InstanceIcon width={14} height={14} className="text-brand" data-component-icon="instance" />
  return <LayerKindIcon kind={node.kind} />
}
