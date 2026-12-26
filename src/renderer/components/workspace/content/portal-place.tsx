import { Component, type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  createPortalTarget,
  forgetPlaces,
  keepPlaces,
  movePortalTarget,
} from "./move-portal-target";

interface KeptProps {
  readonly target: HTMLElement;
  readonly parent: HTMLElement | null;
  readonly children: ReactNode;
}

class PlacesKeptBeforeCommit extends Component<KeptProps> {
  override getSnapshotBeforeUpdate(): null {
    keepPlaces(this.props.target);
    return null;
  }

  override componentDidUpdate(): void {
    const { target, parent } = this.props;
    if (target.parentElement === parent) forgetPlaces(target);
  }

  override render(): ReactNode {
    return this.props.children;
  }
}

export function PortalPlace({
  parent,
  children,
}: {
  parent: HTMLElement | null;
  children: ReactNode;
}): React.JSX.Element {
  const [target] = useState(createPortalTarget);
  useEffect(() => {
    if (parent?.isConnected && target.parentElement !== parent) movePortalTarget(parent, target);
  }, [parent, target]);
  useEffect(() => () => target.remove(), [target]);
  return (
    <PlacesKeptBeforeCommit target={target} parent={parent}>
      {createPortal(children, target)}
    </PlacesKeptBeforeCommit>
  );
}
