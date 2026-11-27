import type { ComponentType, SVGProps } from 'react'
import RawUilArrowLeft from '@iconscout/react-unicons/icons/uil-arrow-left'
import RawUilArrowRight from '@iconscout/react-unicons/icons/uil-arrow-right'
import RawUilAward from '@iconscout/react-unicons/icons/uil-award'
import RawUilBox from '@iconscout/react-unicons/icons/uil-box'
import RawUilCheckCircle from '@iconscout/react-unicons/icons/uil-check-circle'
import RawUilClock from '@iconscout/react-unicons/icons/uil-clock'
import RawUilCloudUpload from '@iconscout/react-unicons/icons/uil-cloud-upload'
import RawUilCommentCheck from '@iconscout/react-unicons/icons/uil-comment-check'
import RawUilCreditCard from '@iconscout/react-unicons/icons/uil-credit-card'
import RawUilEnvelope from '@iconscout/react-unicons/icons/uil-envelope'
import RawUilExclamationTriangle from '@iconscout/react-unicons/icons/uil-exclamation-triangle'
import RawUilExternalLinkAlt from '@iconscout/react-unicons/icons/uil-external-link-alt'
import RawUilFilm from '@iconscout/react-unicons/icons/uil-film'
import RawUilImport from '@iconscout/react-unicons/icons/uil-import'
import RawUilInstagram from '@iconscout/react-unicons/icons/uil-instagram'
import RawUilKeySkeleton from '@iconscout/react-unicons/icons/uil-key-skeleton'
import RawUilLinkedin from '@iconscout/react-unicons/icons/uil-linkedin'
import RawUilLock from '@iconscout/react-unicons/icons/uil-lock'
import RawUilMapMarker from '@iconscout/react-unicons/icons/uil-map-marker'
import RawUilMobileAndroid from '@iconscout/react-unicons/icons/uil-mobile-android'
import RawUilMusicNote from '@iconscout/react-unicons/icons/uil-music-note'
import RawUilPause from '@iconscout/react-unicons/icons/uil-pause'
import RawUilPhone from '@iconscout/react-unicons/icons/uil-phone'
import RawUilPlay from '@iconscout/react-unicons/icons/uil-play'
import RawUilPlus from '@iconscout/react-unicons/icons/uil-plus'
import RawUilSearch from '@iconscout/react-unicons/icons/uil-search'
import RawUilSetting from '@iconscout/react-unicons/icons/uil-setting'
import RawUilShieldCheck from '@iconscout/react-unicons/icons/uil-shield-check'
import RawUilShoppingBag from '@iconscout/react-unicons/icons/uil-shopping-bag'
import RawUilSignout from '@iconscout/react-unicons/icons/uil-signout'
import RawUilSpinnerAlt from '@iconscout/react-unicons/icons/uil-spinner-alt'
import RawUilStore from '@iconscout/react-unicons/icons/uil-store'
import RawUilSync from '@iconscout/react-unicons/icons/uil-sync'
import RawUilTagAlt from '@iconscout/react-unicons/icons/uil-tag-alt'
import RawUilTimes from '@iconscout/react-unicons/icons/uil-times'
import RawUilTrashAlt from '@iconscout/react-unicons/icons/uil-trash-alt'
import RawUilTruck from '@iconscout/react-unicons/icons/uil-truck'
import RawUilTwitter from '@iconscout/react-unicons/icons/uil-twitter'
import RawUilUsersAlt from '@iconscout/react-unicons/icons/uil-users-alt'
import RawUilVideo from '@iconscout/react-unicons/icons/uil-video'
import RawUilVolumeMute from '@iconscout/react-unicons/icons/uil-volume-mute'
import RawUilVolumeUp from '@iconscout/react-unicons/icons/uil-volume-up'
import RawUilWallet from '@iconscout/react-unicons/icons/uil-wallet'

export interface LoomiIconProps extends SVGProps<SVGSVGElement> {
  size?: string | number
  color?: string
}

function wrapUnicon(
  Icon: ComponentType<{ size?: string | number; color?: string } & SVGProps<SVGSVGElement>>,
) {
  return function LoomiIcon({
    size = '1em',
    color = 'currentColor',
    ...rest
  }: LoomiIconProps) {
    return <Icon aria-hidden="true" size={size} color={color} {...rest} />
  }
}

export const UilShieldCheck = wrapUnicon(RawUilShieldCheck)
export const UilShoppingBag = wrapUnicon(RawUilShoppingBag)
export const UilTruck = wrapUnicon(RawUilTruck)
export const UilMobileAndroid = wrapUnicon(RawUilMobileAndroid)
export const UilVideo = wrapUnicon(RawUilVideo)
export const UilWallet = wrapUnicon(RawUilWallet)
export const UilCheckCircle = wrapUnicon(RawUilCheckCircle)
export const UilArrowRight = wrapUnicon(RawUilArrowRight)
export const UilArrowLeft = wrapUnicon(RawUilArrowLeft)
export const UilAward = wrapUnicon(RawUilAward)
export const UilLock = wrapUnicon(RawUilLock)
export const UilTimes = wrapUnicon(RawUilTimes)
export const UilPlay = wrapUnicon(RawUilPlay)
export const UilPause = wrapUnicon(RawUilPause)
export const UilVolumeUp = wrapUnicon(RawUilVolumeUp)
export const UilVolumeMute = wrapUnicon(RawUilVolumeMute)
export const UilMapMarker = wrapUnicon(RawUilMapMarker)
export const UilPhone = wrapUnicon(RawUilPhone)
export const UilCreditCard = wrapUnicon(RawUilCreditCard)
export const UilExternalLinkAlt = wrapUnicon(RawUilExternalLinkAlt)
export const UilSignout = wrapUnicon(RawUilSignout)
export const UilSetting = wrapUnicon(RawUilSetting)
export const UilCloudUpload = wrapUnicon(RawUilCloudUpload)
export const UilSearch = wrapUnicon(RawUilSearch)
export const UilTagAlt = wrapUnicon(RawUilTagAlt)
export const UilTrashAlt = wrapUnicon(RawUilTrashAlt)
export const UilPlus = wrapUnicon(RawUilPlus)
export const UilClock = wrapUnicon(RawUilClock)
export const UilExclamationTriangle = wrapUnicon(RawUilExclamationTriangle)
export const UilEnvelope = wrapUnicon(RawUilEnvelope)
export const UilKeySkeleton = wrapUnicon(RawUilKeySkeleton)
export const UilStore = wrapUnicon(RawUilStore)
export const UilSync = wrapUnicon(RawUilSync)
export const UilSpinnerAlt = wrapUnicon(RawUilSpinnerAlt)
export const UilImport = wrapUnicon(RawUilImport)
export const UilBox = wrapUnicon(RawUilBox)
export const UilFilm = wrapUnicon(RawUilFilm)
export const UilUsersAlt = wrapUnicon(RawUilUsersAlt)
export const UilInstagram = wrapUnicon(RawUilInstagram)
export const UilCommentCheck = wrapUnicon(RawUilCommentCheck)
export const UilTwitter = wrapUnicon(RawUilTwitter)
export const UilLinkedin = wrapUnicon(RawUilLinkedin)
export const UilMusicNote = wrapUnicon(RawUilMusicNote)
