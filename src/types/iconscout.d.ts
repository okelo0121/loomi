declare module '@iconscout/react-unicons' {
  import type { ComponentType, SVGProps } from 'react'

  export interface UniconProps extends SVGProps<SVGSVGElement> {
    color?: string
    size?: string | number
  }

  const icons: Record<string, ComponentType<UniconProps>>
  export const UilShieldCheck: ComponentType<UniconProps>
  export const UilShoppingBag: ComponentType<UniconProps>
  export const UilTruck: ComponentType<UniconProps>
  export const UilMobileAndroid: ComponentType<UniconProps>
  export const UilVideo: ComponentType<UniconProps>
  export const UilWallet: ComponentType<UniconProps>
  export const UilCheckCircle: ComponentType<UniconProps>
  export const UilArrowRight: ComponentType<UniconProps>
  export const UilArrowLeft: ComponentType<UniconProps>
  export const UilLock: ComponentType<UniconProps>
  export default icons
}

declare module '@iconscout/react-unicons/icons/*' {
  import type { ComponentType, SVGProps } from 'react'

  export interface UniconProps extends SVGProps<SVGSVGElement> {
    color?: string
    size?: string | number
  }

  const Icon: ComponentType<UniconProps>
  export default Icon
}
