"use client"

import * as React from "react"
import { Select as SelectPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { ChevronDownIcon, CheckIcon } from "lucide-react"
import { menuChoice, menuPanel, menuRow } from "./menu-styles"

function Select({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Root>) {
  return <SelectPrimitive.Root data-slot="select" {...props} />
}

function SelectGroup({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("scroll-my-1 p-1", className)}
      {...props}
    />
  )
}

function SelectValue({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  size?: "sm" | "default"
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "group/select flex w-fit max-w-full min-w-0 cursor-pointer items-center justify-between gap-3 rounded-lg border border-input bg-card px-3 py-2 text-start text-base text-foreground transition-colors outline-none hover:border-primary/50 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 data-open:border-primary data-open:ring-2 data-open:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive data-[size=default]:min-h-11 data-[size=sm]:min-h-10 *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate",
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDownIcon aria-hidden className="pointer-events-none size-4 shrink-0 text-muted-foreground group-data-open/select:rotate-180" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

function SelectContent({
  className,
  children,
  position = "popper",
  align = "start",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        className={cn(menuPanel, "relative max-h-[min(22rem,var(--radix-select-content-available-height))] w-max min-w-[max(9rem,var(--radix-select-trigger-width))] max-w-[min(26rem,calc(100vw-1.5rem))] origin-(--radix-select-content-transform-origin) overflow-hidden", className)}
        position={position}
        align={align}
        sideOffset={5}
        collisionPadding={12}
        {...props}
      >
        <SelectPrimitive.Viewport className="w-full overscroll-contain">
          {children}
        </SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn("px-1.5 py-1 text-xs text-muted-foreground", className)}
      {...props}
    />
  )
}

function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        menuRow, menuChoice, "w-full [overflow-wrap:anywhere]",
        className
      )}
      {...props}
    >
      <span className="pointer-events-none absolute right-2.5 flex size-4 items-center justify-center text-primary">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="pointer-events-none" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  )
}

type FormSelectProps = {
  id?: string
  name: string
  defaultValue: string
  options: readonly { value: string; label: string }[]
  "aria-label"?: string
  className?: string
  disabled?: boolean
}

/** Radix reserves an empty item value. Prefix the internal ID and submit the original form value. */
function FormSelect(props: FormSelectProps) {
  return <FormSelectField key={props.defaultValue} {...props} />
}

function FormSelectField({ name, defaultValue, options, disabled, ...trigger }: FormSelectProps) {
  const initial = options.find(option => option.value === defaultValue)?.value ?? options[0]?.value ?? ""
  const [value, setValue] = React.useState(initial)
  const field = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    const form = field.current?.form
    const reset = () => setValue(initial)
    form?.addEventListener("reset", reset)
    return () => form?.removeEventListener("reset", reset)
  }, [initial])

  return <>
    <input ref={field} type="hidden" name={name} value={value} disabled={disabled} />
    <Select value={`v:${value}`} onValueChange={id => setValue(id.slice(2))} disabled={disabled}>
      <SelectTrigger {...trigger}><SelectValue>{options.find(option => option.value === value)?.label}</SelectValue></SelectTrigger>
      <SelectContent>
        {options.map(option => <SelectItem key={option.value} value={`v:${option.value}`} textValue={option.label}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  </>
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

export {
  FormSelect,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
