import SwiftUI
import UIKit

/// UIKit handles the lift, row animations and edge scrolling. Its move delegate
/// lets us tick on each change of position and save only the final drop.
struct PageList: UIViewRepresentable {
    let model: CanvasModel
    let showsToggle: Bool
    let pick: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UICollectionView {
        var configuration = UICollectionLayoutListConfiguration(appearance: .plain)
        configuration.showsSeparators = false
        configuration.backgroundColor = .clear
        let list = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewCompositionalLayout.list(using: configuration))
        list.backgroundColor = .clear
        list.contentInsetAdjustmentBehavior = .never
        list.contentInset = UIEdgeInsets(top: showsToggle ? 6 : 0, left: 0, bottom: 12, right: 0)
        list.register(UICollectionViewListCell.self, forCellWithReuseIdentifier: "page")
        list.dataSource = context.coordinator
        list.delegate = context.coordinator
        let press = UILongPressGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.drag(_:)))
        press.minimumPressDuration = 0.35
        press.delegate = context.coordinator
        list.addGestureRecognizer(press)
        return list
    }

    func updateUIView(_ list: UICollectionView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        let changed = model.pages != coordinator.pages
        if changed || !model.canEdit { coordinator.cancel(in: list) }
        if changed {
            coordinator.pages = model.pages
            list.reloadData()
        }
    }

    @MainActor
    final class Coordinator: NSObject, UICollectionViewDataSource, UICollectionViewDelegate, UIGestureRecognizerDelegate {
        var parent: PageList
        var pages: [CanvasPage]
        private var target: IndexPath?
        private var grabOffset: CGFloat = 0
        private let tick = UISelectionFeedbackGenerator()

        init(_ parent: PageList) {
            self.parent = parent
            pages = parent.model.pages
        }

        func collectionView(_ list: UICollectionView, numberOfItemsInSection section: Int) -> Int {
            pages.count + (parent.showsToggle ? 1 : 0)
        }

        func collectionView(_ list: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
            let cell = list.dequeueReusableCell(withReuseIdentifier: "page", for: indexPath)
            cell.configurationUpdateHandler = { cell, state in
                var background = UIBackgroundConfiguration.clear()
                if state.isReordering {
                    background.backgroundColor = .secondarySystemGroupedBackground
                    background.cornerRadius = 14
                    background.strokeColor = .separator
                    background.strokeWidth = 0.5
                }
                cell.backgroundConfiguration = background
            }
            let model = parent.model
            if indexPath.item == pages.count {
                cell.contentConfiguration = UIHostingConfiguration {
                    VStack(spacing: 0) {
                        Divider().padding(.horizontal, 12).padding(.top, 6)
                        EditingDisabledToggle(model: model)
                    }
                }.margins(.all, 0)
            } else {
                let page = pages[indexPath.item], pick = parent.pick
                cell.contentConfiguration = UIHostingConfiguration {
                    PageRow(model: model, page: page, pick: pick)
                }.margins(.all, 0)
            }
            return cell
        }

        func collectionView(_ list: UICollectionView, didSelectItemAt indexPath: IndexPath) {
            list.deselectItem(at: indexPath, animated: false)
            guard indexPath.item < pages.count else { return }
            parent.pick(pages[indexPath.item].id)
        }

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let list = gesture.view as? UICollectionView, parent.model.canEdit, pages.count > 1,
                  let index = list.indexPathForItem(at: gesture.location(in: list)) else { return false }
            return index.item < pages.count
        }

        @objc func drag(_ press: UILongPressGestureRecognizer) {
            guard let list = press.view as? UICollectionView else { return }
            let point = press.location(in: list)
            switch press.state {
            case .began:
                guard let index = list.indexPathForItem(at: point), let cell = list.cellForItem(at: index),
                      list.beginInteractiveMovementForItem(at: index) else { return }
                grabOffset = cell.center.y - point.y
                target = index
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                tick.prepare()
            case .changed:
                guard target != nil else { return }
                list.updateInteractiveMovementTargetPosition(CGPoint(x: list.bounds.midX, y: point.y + grabOffset))
            case .ended:
                guard target != nil else { return }
                target = nil
                list.endInteractiveMovement()
            default:
                cancel(in: list)
            }
        }

        func cancel(in list: UICollectionView) {
            guard target != nil else { return }
            target = nil
            list.cancelInteractiveMovement()
        }

        func collectionView(_ list: UICollectionView, canMoveItemAt indexPath: IndexPath) -> Bool {
            parent.model.canEdit && pages.count > 1 && indexPath.item < pages.count
        }

        func collectionView(_ list: UICollectionView, targetIndexPathForMoveOfItemFromOriginalIndexPath original: IndexPath,
                            atCurrentIndexPath current: IndexPath, toProposedIndexPath proposed: IndexPath) -> IndexPath {
            // The editing switch scrolls with the side panel, but is never a drop position.
            let next = IndexPath(item: min(proposed.item, pages.count - 1), section: 0)
            if let target, next != target {
                self.target = next
                tick.selectionChanged()
                tick.prepare()
            }
            return next
        }

        func collectionView(_ list: UICollectionView, moveItemAt source: IndexPath, to destination: IndexPath) {
            guard source != destination else { return }
            let original = pages
            pages.insert(pages.remove(at: source.item), at: destination.item)
            Task { [model = parent.model] in
                await model.movePage(from: source.item, to: destination.item, in: original)
            }
        }
    }
}

private struct PageRow: View {
    @ObservedObject var model: CanvasModel
    let page: CanvasPage
    let pick: (String) -> Void

    var body: some View {
        let current = page.id == model.activePageID
        let pages = model.pages
        let summary = pageSummary
        HStack(spacing: 12) {
            Image(systemName: current ? "doc.fill" : "doc").font(.title3)
                .foregroundStyle(ComposerColors.action).frame(width: 28)
            VStack(alignment: .leading, spacing: 3) {
                Text(page.name).lineLimit(2).multilineTextAlignment(.leading)
                Text(summary).font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if current { Image(systemName: "checkmark").font(.caption).foregroundStyle(ComposerColors.action) }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(minHeight: 48).contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { pick(page.id) }
        .accessibilityLabel(page.name)
        .accessibilityValue(summary)
        .accessibilityAddTraits(current ? [.isSelected] : [])
        .accessibilityActions {
            if model.canEdit, let index = pages.firstIndex(of: page) {
                if index > 0 {
                    Button("Move up") { Task { await model.movePage(from: index, to: index - 1, in: pages) } }
                }
                if index + 1 < pages.count {
                    Button("Move down") { Task { await model.movePage(from: index, to: index + 1, in: pages) } }
                }
            }
        }
    }

    /// "4 frames · 2 here": the page's frames and the people currently on it.
    private var pageSummary: String {
        let frames = model.canvas.map { canvas in canvas.frames.filter { canvas.pageID(for: $0) == page.id }.count } ?? 0
        var parts = ["\(frames) \(frames == 1 ? "frame" : "frames")"]
        // Only collaborators known to be on this page; agents report no page.
        let here = model.presences.filter { $0.viewport?.pageId == page.id }.count
        if here > 0 { parts.append("\(here) here") }
        return parts.joined(separator: " · ")
    }
}

struct EditingDisabledToggle: View {
    @ObservedObject var model: CanvasModel

    var body: some View {
        Toggle(isOn: $model.editingDisabled) {
            HStack(spacing: 12) {
                Image(systemName: model.editingDisabled ? "lock.fill" : "lock.open").font(.title3)
                    .foregroundStyle(ComposerColors.action).frame(width: 28)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Disable editing")
                    Text("View, comment and ask agents only").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .tint(Color(uiColor: .systemGreen))
        .padding(.horizontal, 12).padding(.vertical, 8).frame(minHeight: 56)
        .accessibilityIdentifier("canvas.editingDisabled")
    }
}
