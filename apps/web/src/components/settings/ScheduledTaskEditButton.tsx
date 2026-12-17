import { T, useGT } from "gt-react";
import { PencilIcon } from "lucide-react";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function ScheduledTaskEditButton(props: {
  readonly title: string;
  readonly disabled?: boolean;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={<T>Edit automation</T>}
      render={
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-haspopup="dialog"
          aria-label={gt`Edit ${{ title: props.title }}`}
          disabled={props.disabled}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            props.onEdit();
          }}
        />
      }
    >
      <PencilIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
