import { installBleed } from './bleed'
import { postToEditor } from './channel'
import { installCommands, installFrameUpdates } from './commands'
import { installEdit } from './edit'
import { installHold } from './hold'
import { installKeyRelay } from './keyRelay'
import { installWheelRelay } from './wheelRelay'
import { installProto } from './proto'
import { installReplay } from './replay'
import { installImageEvents } from './serialize'
import { installSheets } from './sheets'
import { installText } from './text'
import { editing } from './textSelection'
import { limitPreviewAnimation } from './timers'

/* Listener registration order matters when prototype and editing handlers share an event. */

if (document.currentScript?.hasAttribute('data-v-preview')) limitPreviewAnimation(() => editing)
installReplay()
installHold()
installImageEvents()
installProto()
installSheets()
installBleed()
installText()
installEdit()
installKeyRelay()
installWheelRelay()
installFrameUpdates()
installCommands()
postToEditor({ type: 'doop:frame-ready' })
