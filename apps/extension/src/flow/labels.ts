import type { FlowAspect, UiLanguage, VideoResolution } from '@scenewright/shared';

/**
 * Every selector and label the drivers use, in one place. Controls are found
 * by accessible role and name (aria-label, then visible text), never by CSS
 * class. Entries marked "seen 03/12" were observed in the live English UI
 * during the spike; the rest still need a live check (see the phase report).
 */
export interface FlowLabels {
  /**
   * Prompt box: "What do you want to create?" in the main composer (seen 03/12);
   * "Describe your goal" while Flow Agent is on, "What’s next?" once its chat has a
   * message, "What do you want to change?" on an /edit/ page (all seen 04/12).
   */
  composerTextbox: RegExp;
  /** Generate button beside the composer. Seen 03/12. */
  submitButton: RegExp;
  /** Opens the generation settings panel. Seen 03/12. */
  settingsTrigger: RegExp;
  /** Toggles the Flow Agent panel. Seen 03/12. */
  agentToggle: RegExp;
  /** A control that only exists while the Flow Agent panel is open. Seen 03/12. */
  agentPanelMarker: RegExp;
  /**
   * The Agent side panel's own close button. A new project can open with the Agent as a
   * side panel and no Flow Agent toggle on the page; closing it brings the toggle back
   * (seen 09/12).
   */
  agentPanelClose: RegExp;
  /** Sidebar entry that shows every result of the project ("dashboard All media", seen 11/12). */
  allMediaNav: RegExp;
  /**
   * Other sidebar sections that replace the results grid ("image Images", "accessibility_new Characters",
   * "movie Scenes", seen 11/12). After a character is saved Flow stays on Characters, where no result tile shows.
   */
  sectionNav: RegExp;
  /** Settings radios. Seen 03/12 (names carry a Material icon word before the label). */
  mode: { image: RegExp; video: RegExp };
  videoMode: { frames: RegExp; ingredients: RegExp };
  aspect: Record<FlowAspect, RegExp>;
  /** Image mode's aspect picker: a menu button named after the current ratio (seen 08/12). */
  aspectMenu: RegExp;
  /** An entry of that menu, e.g. "9:16 Stories". */
  aspectItem: Record<FlowAspect, RegExp>;
  singleOutput: RegExp;
  resolution: Record<VideoResolution, RegExp>;
  lengthInput: RegExp;
  modelFamily: RegExp;
  /** Composer attachments. Ingredient button seen 03/12; frame slots and picker unverified. */
  addIngredients: RegExp;
  frameStart: RegExp;
  frameEnd: RegExp;
  assetPickerHeading: RegExp;
  /** The asset picker's list and search box (seen 04/12: the picker has no heading). */
  assetPickerList: RegExp;
  assetSearch: RegExp;
  addToPrompt: RegExp;
  clearPrompt: RegExp;
  /** Result card menu: "More options" > "Download" > "1K Original size". Seen 03/12 for images. */
  moreOptions: RegExp;
  download: RegExp;
  /** Download button on a result's detail page (seen 04/12; grid tiles have no menu button). */
  downloadMedia: RegExp;
  downloadImage: RegExp;
  downloadVideo: RegExp;
  /**
   * Any size option, taken when the menu has no "Original size" one: menus
   * differ between account tiers and model releases (10/12 showed
   * "1K Original size (1K)", "2K Upscaled", "4K Upscaled").
   */
  downloadAnySize: RegExp;
  /** Upload: "Add media menu" seen 03/12; the upload item is unverified. */
  addMedia: RegExp;
  uploadItem: RegExp;
  /**
   * The "Rights to use this image" dialog Flow shows for an uploaded file before
   * it takes it (seen 10/12). Its confirm button's wording is unverified.
   */
  uploadRights: { heading: RegExp; confirm: RegExp; dismiss: RegExp };
  /** alt text of reference thumbnails on a result's detail page. Seen 03/12. */
  ingredientImageAlt: string;
  /** Result links: /project/<project>/edit/<media uuid>. Seen 03/12. */
  editLink: RegExp;
  /**
   * The detail page's "Edit" button. Since 11/12 the page shows a toolbar (Select, Crop, Edit, Animate)
   * and no prompt box until Edit is pressed.
   */
  detailEdit: RegExp;
  /** The detail page's list of an image's versions; each version carries its media id (seen 11/12). */
  historyRegion: RegExp;
  detailTitleSelector: string;
  /** Warnings that pause the whole queue (wording from Flow Kit's browser.js plus English). */
  restriction: { unusual_activity: RegExp; captcha: RegExp; extension_warning: RegExp };
  /** A failed result card or detail page. Unverified wording. */
  failure: RegExp;
  /** Flow Agent replies. "I will generate ..." then a completion message; seen 03/12 in spirit, wording varies. */
  agentDone: RegExp;
  agentError: RegExp;
  /** Credit cost shown for the current settings, if Flow shows one. Unverified (the Chinese UI showed "N 个点数"). */
  creditCost: RegExp;
  /** Banner once the account has no credits (seen 04/12 in the Flow Agent panel). */
  outOfCredits: RegExp;
  percent: RegExp;
  /** The Characters tab of the ingredient picker (seen 04/12 among All, Images, Videos, Voices, Characters). */
  pickerCharactersTab: RegExp;
  /**
   * The picker's All tab. The picker reopens on the tab used last (seen 09/12: after a
   * mention it reopened on Characters), so images are looked for under All.
   */
  pickerAllTab: RegExp;
  /**
   * The picker's Voices tab (seen 10/12): options read "voice_selection <Name> <Gender, trait, pitch>",
   * and the pane beside them has a "Sample dialogue" box, a "Customize performance" box and this button.
   */
  pickerVoicesTab: RegExp;
  voicePreviewPlay: RegExp;
  /** Confirms the picked media in the "Select media" dialog (seen 04/12 on the character page). */
  addMediaConfirm: RegExp;
  /** The character page, /project/<id>/character[/<character uuid>] (seen 04/12). */
  character: {
    page: RegExp;
    /** Sidebar entry that opens it ("accessibility_new Characters"). */
    nav: RegExp;
    /** Starts a new character when the project already lists some. Unverified. */
    newCharacter: RegExp;
    describe: RegExp;
    addFromProject: RegExp;
    /** alt of the picture Flow draws for a new character. */
    generatedImageAlt: RegExp;
    name: RegExp;
    personality: RegExp;
    selectVoice: RegExp;
    voiceDialog: RegExp;
    voiceSearch: RegExp;
    voicePerformance: RegExp;
    addToCharacter: RegExp;
    /** A performance note turns the voice into a new custom voice with its own name (seen 04/12). */
    voiceName: RegExp;
    saveNewVoice: RegExp;
    /** The page's voice button once a voice is set: "voice_selection <voice>". */
    voiceSet: RegExp;
    done: RegExp;
    goBack: RegExp;
    /** On a character's page (seen 04/12); the confirmation it may ask for is unverified. */
    moveToTrash: RegExp;
    confirmTrash: RegExp;
    /** Picture slots under the character's picture (seen 04/12): Portrait is filled when Flow draws it, "Create body" draws a body view. */
    portrait: RegExp;
    createBody: RegExp;
    /**
     * Upload on the new-character page (fills Portrait) and in an empty Body
     * slot after "Create body" (seen 10/12): it opens a file input Flow adds to the page.
     */
    upload: RegExp;
    /** The prompt box "Create body" opens. */
    bodyPrompt: RegExp;
  };
  /** Flow's home page and a new project (home controls seen 04/12). */
  flowProject: {
    /** The project page's way back to the home page. */
    home: RegExp;
    newProject: RegExp;
    /** A project page, /project/<uuid> (its grid). */
    page: RegExp;
    /** The project title box at the top of the project page ("Editable text", seen 04/12). */
    title: RegExp;
    /** The browser tab's title on a project page: it follows the saved project name (seen 04/12). */
    documentTitle: RegExp;
  };
}

const EN: FlowLabels = {
  composerTextbox: /^(What do you want to create\?|What do you want to change\?|Describe your goal|What['’]s next\?|Describe body and outfit(…|\.\.\.)?|Describe your character(…|\.\.\.)?)$/,
  submitButton: /^Start generation$/,
  settingsTrigger: /^Settings trigger$/,
  agentToggle: /^Flow Agent$/,
  agentPanelMarker: /^Open session history$/,
  agentPanelClose: /^Close$/,
  allMediaNav: /^(dashboard )?All media$/,
  sectionNav: /^(image Images|accessibility_new Characters|movie Scenes)$/,
  mode: { image: /(^|\s)Image$/, video: /(^|\s)Video$/ },
  videoMode: { frames: /(^|\s)Frames$/, ingredients: /(^|\s)Ingredients$/ },
  aspect: { '9:16': /(^|\s)9:16$/, '16:9': /(^|\s)16:9$/ },
  aspectMenu: /^Aspect ratio: /,
  aspectItem: { '9:16': /^9:16(\s|$)/, '16:9': /^16:9(\s|$)/ },
  singleOutput: /^x1$/,
  resolution: { '360p': /^360p(\s|$)/, '720p': /^720p(\s|$)/ },
  lengthInput: /^Length$/,
  modelFamily: /^Select model family$/,
  addIngredients: /^Add ingredients to the prompt box$/,
  frameStart: /^Start$/,
  frameEnd: /^End$/,
  assetPickerHeading: /^(Select|Choose) (an? )?(frame |reference )?(image|asset|media|ingredient)/i,
  assetPickerList: /^Asset list$/,
  assetSearch: /^Search assets$/,
  addToPrompt: /^Add to prompt$/i,
  clearPrompt: /^Clear prompt$/i,
  moreOptions: /^More options$/,
  download: /^Download$/,
  downloadMedia: /^Download media$/,
  downloadImage: /^\d+K Original size\b/i,
  downloadVideo: /Original size/i,
  downloadAnySize: /^(\d+K|\d{3,4}p)\b/i,
  addMedia: /^Add media menu$/,
  uploadItem: /^(file_upload |upload )?Upload/i,
  uploadRights: {
    heading: /^Rights to use this (image|file|media|content)/i,
    confirm: /^(\S+ )?(I agree|Agree|I accept|Accept|Agree and (continue|upload)|Continue|Upload|Confirm|OK|Okay|Got it|I understand)$/i,
    dismiss: /^(\S+ )?(Cancel|Close|Back|No|Decline|Don['’]t agree)$/i,
  },
  ingredientImageAlt: 'Ingredient image',
  detailEdit: /^(edit )?Edit$/,
  historyRegion: /^History$/,
  editLink: /\/edit\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/,
  detailTitleSelector: 'h1, h2, [role="heading"]',
  restriction: {
    unusual_activity: /unusual activity|hoạt động bất thường|异常活动/i,
    captcha: /captcha|verify (that )?you('re| are) (not a robot|human)/i,
    extension_warning:
      /extensions? (that )?(modify|change|interfere)|extension.{0,50}(modif|interfer)|tiện ích.{0,30}(sửa|thay đổi)|(?:修改|更改|改动).{0,16}(?:网页|页面).{0,16}(?:扩展|插件)/i,
  },
  // A failed tile reads "warning Failed <reason>" (seen 08/12), the reason possibly Flow's unusual-activity notice.
  failure: /generation failed|failed to generate|could ?n['’]?t generate|unable to generate|violat|against our polic|policies|^failed$|unusual activity/i,
  // "Generated the 16:9 image of the calm mountain lake at golden hour with Nano Banana 3." seen 11/12.
  agentDone:
    /\b(I['’]ve|I have) (now )?(generated|created|finished)|\b(all|both) (\d+ |of the )?(images?|videos?) (are|have been) (generated|created|ready)|generated all|\b(generated|created) (the|both|your|an?|\d+) ([^.]*? )?(images?|videos?)\b/i,
  agentError: /something went wrong|an error occurred|(I can['’]?not|I can['’]t|I couldn['’]t|I was unable to|I'm unable to) (generate|create|complete|find)/i,
  creditCost: /(\d+)\s*credits?\b/i,
  outOfCredits: /You['’]re out of (Google )?Flow credits/i,
  percent: /\b(\d{1,3})\s?%/,
  pickerCharactersTab: /^(accessibility_new )?Characters$/,
  pickerAllTab: /^(dashboard )?All$/,
  pickerVoicesTab: /^(\S+ )?Voices$/,
  voicePreviewPlay: /^(play_arrow )?Play preview$/,
  addMediaConfirm: /^Add media$/,
  character: {
    page: /\/project\/[0-9a-f-]{36}\/character(?:\/([^/?#]+))?\/?$/,
    nav: /^(accessibility_new )?Characters$/,
    newCharacter: /^(add )?(New|Create( a)?) character$/i,
    describe: /^Describe your character/,
    addFromProject: /^(add )?Add from project$/,
    generatedImageAlt: /^Generated character image$/,
    name: /^Character name$/,
    personality: /^Character personality$/,
    selectVoice: /^(voice_selection )?Select a voice$/,
    voiceDialog: /^Select a voice$/,
    voiceSearch: /^Search/,
    voicePerformance: /^Describe the voice performance style/,
    addToCharacter: /^Add to character$/,
    voiceName: /^Enter voice name$/,
    saveNewVoice: /^(save )?Save new voice$/,
    voiceSet: /^voice_selection (?!Select a voice$)\S/,
    done: /^Done$/,
    goBack: /^Go back$/,
    moveToTrash: /^(delete )?Move to trash$/,
    confirmTrash: /^(delete )?(Move to trash|Delete|Confirm|OK|Yes)$/i,
    portrait: /(^|\s)Portrait$/,
    createBody: /^(accessibility_new ?)?Create body$/,
    upload: /^(upload )?Upload$/,
    bodyPrompt: /^Describe body and outfit/,
  },
  flowProject: {
    home: /^Home$/,
    newProject: /^(add )?New project$/,
    page: /^\/project\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/,
    title: /^Editable text$/,
    documentTitle: /^Google Flow - (.+)$/,
  },
};

const LABELS: Record<UiLanguage, FlowLabels> = { en: EN };

export function labelsFor(language: UiLanguage): FlowLabels {
  return LABELS[language];
}
