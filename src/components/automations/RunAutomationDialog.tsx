import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { Automation } from '@/types/automations'

/** The values a run starts with: each param's default, else empty. */
export function initialParamValues(
  automation: Automation
): Record<string, string> {
  return Object.fromEntries(
    automation.params.map(param => [param.name, param.default ?? ''])
  )
}

/** Params without a value and without a default: the run cannot start. */
export function missingParams(
  automation: Automation,
  values: Record<string, string>
): string[] {
  return automation.params
    .filter(param => !values[param.name]?.trim() && param.default === undefined)
    .map(param => param.name)
}

/**
 * "Run now" for an automation with params (#175): one field per param,
 * filled with its default. Start is off while a param without a default is
 * empty.
 */
export function RunAutomationDialog({
  automation,
  open,
  onOpenChange,
  onRun,
}: {
  automation: Automation
  open: boolean
  onOpenChange: (open: boolean) => void
  onRun: (params: Record<string, string>) => void
}) {
  const [values, setValues] = useState(() => initialParamValues(automation))
  const missing = missingParams(automation, values)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="run-automation-dialog">
        <form
          className="flex flex-col gap-4"
          onSubmit={event => {
            event.preventDefault()
            if (missing.length === 0) onRun(values)
          }}
        >
          <DialogHeader>
            <DialogTitle>Run {automation.name}</DialogTitle>
            <DialogDescription>
              The run starts in a new session.
            </DialogDescription>
          </DialogHeader>
          {automation.params.map((param, index) => (
            <div key={param.name} className="flex flex-col gap-1.5">
              <Label htmlFor={`run-param-${param.name}`}>
                {param.label || param.name}
              </Label>
              <Input
                id={`run-param-${param.name}`}
                autoFocus={index === 0}
                value={values[param.name] ?? ''}
                placeholder={param.default ?? ''}
                data-testid={`run-param-${param.name}`}
                onChange={event =>
                  setValues(current => ({
                    ...current,
                    [param.name]: event.target.value,
                  }))
                }
              />
            </div>
          ))}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={missing.length > 0}
              data-testid="run-automation-start"
            >
              Start run
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
